// libghostty-vt calls its write_pty callback through a function table; this trampoline
// forwards those calls to the host import that runtime.ts provides.
extern "env" fn octo_write_pty(terminal: u32, userdata: u32, data: u32, len: u32) void;

export fn ghostty_write_pty(terminal: u32, userdata: u32, data: u32, len: u32) void {
    octo_write_pty(terminal, userdata, data, len);
}
