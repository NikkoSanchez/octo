#!/usr/bin/python3
"""Offline Claude SDK protocol stand-in. Never calls a model or executes tools."""
import json, sys, time, base64, os

def emit(obj):
    raw = json.dumps(obj, ensure_ascii=False) + '\n'
    sys.stdout.write(raw[:9]); sys.stdout.flush(); time.sleep(.001)
    sys.stdout.write(raw[9:]); sys.stdout.flush()

def request(id, name, input):
    emit(dict(type='control_request', request_id=id, request=dict(subtype='can_use_tool', tool_name=name, input=input)))

assert '--input-format' in sys.argv and '--permission-prompt-tool' in sys.argv
permission_mode = sys.argv[sys.argv.index('--permission-mode') + 1]
assert permission_mode in ('manual', 'auto')
assert not any('bypass' in a or 'skip-permissions' in a for a in sys.argv)
config = {}
if os.path.isfile('.claude-fixture-permissions.json'):
    with open('.claude-fixture-permissions.json') as file: config = json.load(file)
reported_mode = config.get('reported_mode', 'default' if permission_mode == 'manual' else 'auto')
def trace(obj):
    if config:
        with open('.claude-fixture-trace.jsonl', 'a') as file: file.write(json.dumps(obj) + '\n')
trace(dict(argv=sys.argv[1:]))
models = [dict(value='default', displayName='Default', supportsEffort=True, supportedEffortLevels=['low','high']),
          dict(value='sonnet', displayName='Sonnet', supportsEffort=True, supportedEffortLevels=['low','high']),
          dict(value='haiku', displayName='Haiku')]
mode = None
user_uuid = None
# Background task frames as Claude Code 2.1.281–2.1.346 emits them (system task_* events, level signal).
def background_started():
    emit(dict(type='assistant', session_id='fixture-session', message=dict(id='bg-tool', content=[dict(type='tool_use', id='toolu_bg', name='Bash', input=dict(command='npm run dev', run_in_background=True))])))
    emit(dict(type='system', subtype='background_tasks_changed', session_id='fixture-session', tasks=[dict(task_id='bfix', task_type='local_bash', description='Dev server')]))
    emit(dict(type='system', subtype='task_started', session_id='fixture-session', task_id='bfix', tool_use_id='toolu_bg', description='Dev server', is_backgrounded=True, task_type='local_bash'))
    emit(dict(type='system', subtype='task_started', session_id='fixture-session', task_id='ambient', description='Watcher', is_backgrounded=True, task_type='local_bash', ambient=True))
    emit(dict(type='user', session_id='fixture-session', message=dict(content=[dict(type='tool_result', tool_use_id='toolu_bg', content='Command running in background with ID: bfix')])))
def answered(**extra):
    emit(dict(type='result', session_id='fixture-session', is_error=False, user_message_uuids=[user_uuid], **extra))
# Claude Code 2.1.302 get_context_usage reply; empty (no apiUsage) until a mode reports a response.
context = {}
for line in sys.stdin:
    obj = json.loads(line)
    trace(obj)
    if obj['type'] == 'control_request' and obj['request'].get('subtype') == 'get_context_usage':
        emit(dict(type='control_response', response=dict(subtype='success', request_id=obj['request_id'], response=context)))
        continue
    if obj['type'] == 'control_request' and obj['request'].get('subtype') == 'get_task_output':
        assert obj['request']['task_id'] == 'bfix'
        emit(dict(type='control_response', response=dict(subtype='success', request_id=obj['request_id'], response=dict(output='listening on :3000\n', total_bytes=19, truncated=False))))
        continue
    if obj['type'] == 'control_request' and obj['request'].get('subtype') == 'stop_task':
        assert obj['request']['task_id'] == 'bfix'
        emit(dict(type='control_response', response=dict(subtype='success', request_id=obj['request_id'], response={})))
        emit(dict(type='system', subtype='background_tasks_changed', session_id='fixture-session', tasks=[]))
        emit(dict(type='system', subtype='task_updated', session_id='fixture-session', task_id='bfix', patch=dict(status='killed', end_time=1790000000000)))
        emit(dict(type='system', subtype='task_notification', session_id='fixture-session', task_id='bfix', tool_use_id='toolu_bg', status='stopped', output_file='/tmp/bfix.output', summary='Background command "Dev server" was stopped'))
        # Claude reports the outcome to the model in a turn of its own.
        emit(dict(type='system', subtype='init', session_id='fixture-session', permissionMode=reported_mode))
        emit(dict(type='assistant', session_id='fixture-session', parent_tool_use_id='toolu_agent', message=dict(id='sub', content=[dict(type='text', text='Subagent')])))
        emit(dict(type='assistant', session_id='fixture-session', message=dict(id='wake', content=[dict(type='text', text='The dev server stopped.')])))
        emit(dict(type='result', session_id='fixture-session', is_error=False, origin=dict(kind='task-notification')))
        continue
    if obj['type'] == 'control_request' and obj['request'].get('subtype') == 'interrupt':
        emit(dict(type='control_response', response=dict(subtype='success', request_id=obj['request_id'], response={})))
        # The stopped turn's tail; the host must not read it as a new turn.
        emit(dict(type='stream_event', session_id='fixture-session', event=dict(type='content_block_delta', index=0, delta=dict(type='text_delta', text='Stale'))))
        emit(dict(type='result', session_id='fixture-session', is_error=True, subtype='error_during_execution', user_message_uuids=[user_uuid]))
        continue
    if obj['type'] == 'control_request':
        emit(dict(type='control_response', response=dict(subtype='success', request_id=obj['request_id'], response=dict(models=models, commands=[dict(name='fixture-review', description='Review fixture files', argumentHint='[path]')], current_permission_mode=reported_mode))))
        continue
    if obj['type'] == 'user':
        content = obj['message']['content']
        mode = next((b['text'] for b in content if b['type'] == 'text'), 'image')
        user_uuid = obj.get('uuid')
        if any(b['type'] == 'image' for b in content):
            assert base64.b64decode(content[-1]['source']['data']) == b'fixture-image'
        emit(dict(type='system', subtype='init', session_id='fixture-session', permissionMode=config.get('runtime_mode', reported_mode)))
        if mode == 'permissions':
            emit(dict(type='result', session_id='fixture-session', is_error=False))
            continue
        if mode == 'ratelimit':
            # Claude Code 2.1.302 rate_limit_event; the other session's event must be ignored.
            emit(dict(type='rate_limit_event', session_id='wrong-session', uuid='x', rate_limit_info=dict(status='rejected', rateLimitType='five_hour', utilization=1)))
            emit(dict(type='rate_limit_event', session_id='fixture-session', uuid='a', rate_limit_info=dict(status='allowed_warning', rateLimitType='seven_day', utilization=0.82, resetsAt=1800000000)))
            emit(dict(type='rate_limit_event', session_id='fixture-session', uuid='b', rate_limit_info=dict(status='allowed', unifiedWindows=dict(five_hour=dict(utilization=0.25, resetsAt=1790000000)))))
            emit(dict(type='rate_limit_event', session_id='fixture-session', uuid='c', rate_limit_info=dict(status='allowed')))
            emit(dict(type='result', session_id='fixture-session', is_error=False))
            continue
        if mode in ('context', 'compact-failed', 'compact-unfinished'):
            api = dict(input_tokens=2, output_tokens=400, cache_creation_input_tokens=1000, cache_read_input_tokens=60000)
            context.update(totalTokens=61002, maxTokens=1000000, rawMaxTokens=1000000, autoCompactThreshold=967000,
                           isAutoCompactEnabled=True, percentage=6, apiUsage=api, gridRows=[[]])
            emit(dict(type='assistant', session_id='fixture-session', message=dict(id='ctx-1', usage=api, content=[dict(type='text', text='Working')])))
            emit(dict(type='system', subtype='status', session_id='fixture-session', status='compacting'))
            emit(dict(type='system', subtype='status', session_id='fixture-session', status='compacting'))
            if mode == 'context':
                context.update(totalTokens=12000, apiUsage=dict(input_tokens=5, output_tokens=50, cache_creation_input_tokens=100, cache_read_input_tokens=0))
                emit(dict(type='system', subtype='compact_boundary', session_id='fixture-session', compact_metadata=dict(trigger='auto', pre_tokens=61002)))
                emit(dict(type='system', subtype='status', session_id='fixture-session', status=None, compact_result='success'))
            elif mode == 'compact-failed':
                emit(dict(type='system', subtype='status', session_id='fixture-session', status=None, compact_result='failed', compact_error='fixture'))
                emit(dict(type='system', subtype='status', session_id='fixture-session', status=None, compact_result='success'))
            emit(dict(type='result', session_id='fixture-session', is_error=False))
            continue
        if mode == 'background':
            background_started()
            emit(dict(type='assistant', session_id='fixture-session', message=dict(id='bg-text', content=[dict(type='text', text='Started')])))
            answered()
            continue
        if mode == 'again':
            emit(dict(type='assistant', session_id='fixture-session', message=dict(id='again', content=[dict(type='text', text='Again')])))
            answered()
            continue
        if mode == 'wake-first':
            # A report turn that was already queued runs before this send's own turn.
            emit(dict(type='assistant', session_id='fixture-session', message=dict(id='wake-first', content=[dict(type='text', text='Reported')])))
            emit(dict(type='result', session_id='fixture-session', is_error=False, origin=dict(kind='task-notification')))
            emit(dict(type='assistant', session_id='fixture-session', message=dict(id='reply', content=[dict(type='text', text='Reply')])))
            answered()
            continue
        if mode == 'background-hold':
            background_started()
            request('approval', 'Bash', dict(command='echo fixture'))
            continue
        if mode == 'disconnect': sys.exit(0)
        if mode == 'error':
            emit(dict(type='result', session_id='fixture-session', is_error=True, errors=['fixture error']))
            continue
        if mode == 'cancel-start': time.sleep(5); continue
        if mode == 'hold':
            request('approval', 'Bash', dict(command='echo fixture'))
            continue
        if mode == 'cancel-request':
            request('approval', 'Bash', dict(command='echo fixture'))
            emit(dict(type='control_cancel_request', request_id='approval'))
            continue
        if mode == 'question':
            request('question', 'AskUserQuestion', dict(questions=[dict(question='Which option?', options=[dict(label='A'), dict(label='B')], multiSelect=False)]))
            continue
        if mode == 'unsupported':
            request('unsupported', 'AskUserQuestion', dict(questions=[dict(question='Which options?', options=[dict(label='A'), dict(label='B')], multiSelect=True)]))
            continue
        # Ignore unrelated session and child-agent text, and suppress completed duplicates.
        emit(dict(type='stream_event', session_id='wrong-session', event=dict(type='content_block_delta', index=0, delta=dict(type='text_delta',text='Wrong'))))
        emit(dict(type='assistant', session_id='fixture-session', parent_tool_use_id='child', message=dict(id='child', content=[dict(type='text',text='Child')])) )
        for index, text in enumerate(['Hello 🐙', ' again']):
            emit(dict(type='stream_event', session_id='fixture-session', event=dict(type='message_start')))
            emit(dict(type='stream_event', session_id='fixture-session', event=dict(type='content_block_delta', index=0, delta=dict(type='text_delta',text=text))))
            msg = dict(type='assistant', session_id='fixture-session', message=dict(id=str(index), content=[dict(type='text',text=text)]))
            emit(msg); emit(msg)
        emit(dict(type='assistant', session_id='fixture-session', message=dict(id='buffered',content=[dict(type='text',text=' fallback'),dict(type='tool_use',id='tool-1',name='Read',input=dict(file_path='secret'))])))
        emit(dict(type='user',session_id='fixture-session',message=dict(content=[dict(type='tool_result',tool_use_id='tool-1',content='token=secret-value',is_error=False)])))
        request('approval', 'Bash', dict(command='echo fixture'))
    elif obj['type'] == 'control_response':
        response = obj['response']['response']; id = obj['response']['request_id']
        if id == 'question': assert response['updatedInput']['answers'] == {'Which option?':'B'}
        elif id == 'unsupported': assert response['behavior'] == 'deny'
        elif id == 'approval':
            assert 'updatedPermissions' not in response
            if response['behavior'] == 'allow': assert response['updatedInput'] == dict(command='echo fixture')
        emit(dict(type='result', session_id='fixture-session', is_error=False))
