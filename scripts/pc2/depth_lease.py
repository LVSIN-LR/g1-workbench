"""End this camera worker on client disconnect, including when its SDK call stalls."""
import base64
import os
import select
import signal
import sys
import time


def read_program():
    data = bytearray()
    while len(data) < 400000:
        chunk = os.read(0, 4096)
        if not chunk:
            raise EOFError('client closed before preview started')
        data.extend(chunk)
        end = data.find(b'\n')
        if end >= 0:
            return base64.b64decode(data[:end], validate=True)
    raise ValueError('preview program exceeds the bootstrap limit')


def supervise(program):
    def interrupted(*_):
        raise SystemExit(0)

    for signum in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(signum, interrupted)
    child = os.fork()
    if child == 0:
        try:
            os.close(0)
            exec(compile(program, '<camera-preview>', 'exec'), {'__name__': '__main__'})
            os._exit(0)
        except SystemExit as exc:
            os._exit(int(exc.code or 0))
        except BaseException:
            import traceback
            traceback.print_exc()
            os._exit(1)
    last_pulse = time.monotonic()
    finished = False
    try:
        while time.monotonic()-last_pulse < 1.5:
            exited, status = os.waitpid(child, os.WNOHANG)
            if exited:
                finished = True
                return os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1
            if select.select([0], [], [], .1)[0]:
                signals = os.read(0, 128)
                if not signals or signals.strip(b'.'):
                    break
                last_pulse = time.monotonic()
    finally:
        if not finished:
            # An unreaped child PID cannot be reassigned to another process.
            os.kill(child, signal.SIGTERM)
            grace = time.monotonic()+.65
            while time.monotonic() < grace:
                if os.waitpid(child, os.WNOHANG)[0]:
                    break
                time.sleep(.02)
            else:
                os.kill(child, signal.SIGKILL)
                os.waitpid(child, 0)
    return 0


if __name__ == '__main__':
    sys.exit(supervise(read_program()))
