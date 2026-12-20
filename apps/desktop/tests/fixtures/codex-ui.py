#!/usr/bin/python3
"""Offline Electron UI fixture. No models, credentials or network; only `edit` writes, and only to the
throwaway checkout the test created."""
import json, os, sys, threading, time, uuid
if '--version' in sys.argv:
    print('codex-cli 0.160.0'); sys.exit(0)
if 'exec' in sys.argv:
    assert sys.argv[sys.argv.index('--sandbox')+1] == 'read-only'
    schema=json.load(open(sys.argv[sys.argv.index('--output-schema')+1]))
    if 'subject' in schema.get('properties', {}):
        with open(sys.argv[sys.argv.index('--output-last-message')+1], 'w') as out:
            json.dump(dict(subject='Update the fixture greeting', body=''), out)
        sys.exit(0)
    sys.exit(1)
owner = str(uuid.uuid4())
turn = 0
active = None
# Background terminals as app-server v2 lists them; nothing is actually started.
terminals = {}
lock = threading.Lock()
def emit(value):
    with lock:
        print(json.dumps(value), flush=True)
def notify(method, **params):
    emit(dict(method=method, params=params))
def finish(text='Fixture response complete.'):
    global active
    if not active: return
    notify('item/agentMessage/delta', threadId=owner, turnId=active, itemId='answer-'+active, delta=text)
    notify('turn/completed', threadId=owner, turn=dict(id=active, status='completed'))
    active = None
for line in sys.stdin:
    obj=json.loads(line); method=obj.get('method'); p=obj.get('params', {})
    if method == 'initialize': emit(dict(id=obj['id'], result={}))
    elif method == 'model/list': emit(dict(id=obj['id'], result=dict(data=[], nextCursor=None)))
    elif method == 'skills/list': emit(dict(id=obj['id'], result=dict(data=[dict(cwd=p['cwds'][0], errors=[], skills=[dict(name='fixture-review', description='Review with an offline fixture', enabled=True, path='/tmp/fixture/SKILL.md')])])))
    elif method in ('thread/start', 'thread/resume'):
        assert p['sandbox'] == 'workspace-write' and p['approvalPolicy'] == 'on-request'
        owner=p.get('threadId', owner); emit(dict(id=obj['id'], result=dict(thread=dict(id=owner))))
    elif method == 'turn/start':
        assert p['sandboxPolicy']['type'] == 'workspaceWrite' and p['approvalPolicy'] == 'on-request'
        turn+=1; active=str(turn)
        emit(dict(id=obj['id'], result=dict(turn=dict(id=active))))
        notify('turn/started', threadId=owner, turn=dict(id=active))
        text=next((i['text'] for i in p['input'] if i['type']=='text'), '')
        if text in ('hold', 'long'):
            notify('item/agentMessage/delta', threadId=owner, turnId=active, itemId='answer-'+active, delta=('Waiting for your next action.' if text == 'hold' else '\n'.join('Reading line %d' % i for i in range(300))))
        elif text == 'work':
            # Reasoning, two commands and a Markdown reply, for the transcript's work rows.
            notify('item/reasoning/summaryTextDelta', threadId=owner, turnId=active, itemId='reason-'+active, delta='Checking the fixture greeting.')
            for index, command in enumerate(('cat example.ts', 'git diff --stat')):
                notify('item/started', threadId=owner, turnId=active, item=dict(id='command-%s-%d' % (active, index), type='commandExecution', command=command, status='inProgress'))
            finish('The greeting is **correct**:\n\n- It says `hello`\n- The file is staged nowhere yet\n\n```ts\nconst greeting = "hello";\n```')
        elif text == 'edit':
            # A plan, a read, a failing command and a file change, finishing after a pause so the
            # running plan can be seen above the composer.
            this = active
            def plan(*statuses):
                notify('turn/plan/updated', threadId=owner, turnId=this, explanation=None,
                       plan=[dict(step=s, status=st) for s, st in zip(('Read the greeting', 'Run the tests', 'Update the greeting'), statuses)])
            plan('completed', 'inProgress', 'pending')
            read = dict(id='read-'+this, type='commandExecution', command='cat example.ts', cwd=p['cwd'], status='completed', exitCode=0, durationMs=40,
                        aggregatedOutput="const greeting = 'hello';\n", commandActions=[dict(type='read', command='cat example.ts', name='example.ts', path=os.path.join(p['cwd'], 'example.ts'))])
            notify('item/completed', threadId=owner, turnId=this, item=read)
            test = dict(id='test-'+this, type='commandExecution', command='pnpm test', cwd=p['cwd'], status='failed', exitCode=1, durationMs=2300,
                        aggregatedOutput='FAIL greeting.test.ts\n  expected "hello" to be "hello there"\n', commandActions=[dict(type='unknown', command='pnpm test')])
            notify('item/completed', threadId=owner, turnId=this, item=test)
            path = os.path.join(p['cwd'], 'example.ts')
            with open(path, 'w') as out: out.write("const greeting = 'hello there';\nexport default greeting;\n")
            change = dict(id='change-'+this, type='fileChange', status='completed', changes=[dict(path=path, kind=dict(type='update', move_path=None),
                          diff="@@ -1 +1,2 @@\n-const greeting = 'hello';\n+const greeting = 'hello there';\n+export default greeting;\n")])
            plan('completed', 'completed', 'inProgress')
            notify('item/completed', threadId=owner, turnId=this, item=change)
            def later():
                time.sleep(1.5)
                if active != this: return
                plan('completed', 'completed', 'completed')
                finish('Updated the greeting.')
            threading.Thread(target=later, daemon=True).start()
        elif text == 'server':
            item = dict(id='server-'+active, type='commandExecution', command="/bin/zsh -lc 'npm run dev'", cwd=p['cwd'], processId='bg-1',
                        source='unifiedExecStartup', status='inProgress', commandActions=[])
            notify('item/started', threadId=owner, turnId=active, item=item)
            notify('item/commandExecution/outputDelta', threadId=owner, turnId=active, itemId=item['id'], delta='Server listening on :3000\n')
            item.update(status='completed', aggregatedOutput='Server listening on :3000\n')
            notify('item/completed', threadId=owner, turnId=active, item=item)
            terminals['bg-1'] = dict(processId='bg-1', itemId=item['id'], command=item['command'], cwd=p['cwd'], osPid=4242, cpuPercent=0.4, rssKb=51200)
            finish('The dev server is running in the background.')
        elif text == 'question':
            emit(dict(id='question-'+active, method='item/tool/requestUserInput', params=dict(threadId=owner, turnId=active, itemId='question', questions=[dict(id='direction', header='Direction', question='Which direction?', isOther=True, options=[dict(label='North', description='Go north.'), dict(label='South', description='Go south.')])], isBlocking=True)))
        elif text == 'approval':
            emit(dict(id='approval-'+active, method='item/commandExecution/requestApproval', params=dict(threadId=owner, turnId=active, itemId='command', command='echo fixture', cwd=p['cwd'], reason='Offline fixture approval')))
        elif '<attached_file' in text:
            # Reports what arrived, so the smoke test can see attached contents reach the agent.
            finish('Received %d attached files; included text: %s' % (text.count('<attached_file'), 'fixture notes' in text))
        else: finish()
    elif method == 'turn/steer':
        assert p['expectedTurnId'] == active
        emit(dict(id=obj['id'], result=dict(turnId=active)))
        notify('item/agentMessage/delta', threadId=owner, turnId=active, itemId='answer-'+active, delta='\nAdditional output while you are reading.')
    elif method == 'thread/backgroundTerminals/list':
        emit(dict(id=obj['id'], result=dict(data=list(terminals.values()), nextCursor=None)))
    elif method == 'thread/backgroundTerminals/terminate':
        emit(dict(id=obj['id'], result=dict(terminated=terminals.pop(p['processId'], None) is not None)))
    elif method == 'thread/backgroundTerminals/clean':
        terminals.clear(); emit(dict(id=obj['id'], result={}))
    elif method == 'turn/interrupt':
        emit(dict(id=obj['id'], result={}))
        if active:
            notify('turn/completed', threadId=owner, turn=dict(id=active, status='interrupted')); active=None
    elif method is None and str(obj.get('id','')).startswith(('question-', 'approval-')):
        finish('Fixture decision received.')
    elif method not in ('initialized', None): emit(dict(id=obj['id'], error=dict(code=-32601, message='Unsupported offline fixture method')))
