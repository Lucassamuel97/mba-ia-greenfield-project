import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProcessFailedError, runProcess } from './process-runner';

const NODE = process.execPath;

/** Whether a process with this id still exists. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function failureOf(run: Promise<unknown>): Promise<ProcessFailedError> {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(ProcessFailedError);
    return error as ProcessFailedError;
  }
  throw new Error('The process was expected to fail');
}

describe('runProcess (integration)', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'streamtube-process-'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  describe('output', () => {
    it('should resolve with what the process wrote to stdout and stderr', async () => {
      const result = await runProcess(
        NODE,
        ['-e', 'process.stdout.write("saída"); process.stderr.write("aviso")'],
        { timeoutMs: 10_000 },
      );

      expect(result.stdout.toString('utf8')).toBe('saída');
      expect(result.stderr).toBe('aviso');
    });

    it('should keep binary output byte for byte', async () => {
      const result = await runProcess(
        NODE,
        [
          '-e',
          'process.stdout.write(Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9]))',
        ],
        { timeoutMs: 10_000 },
      );

      expect(result.stdout).toEqual(
        Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9]),
      );
    });

    it('should pass the arguments as they are, without a shell reading them', async () => {
      const argument = '$(echo injetado); echo "outro" > /dev/null | cat';

      const result = await runProcess(
        NODE,
        ['-e', 'process.stdout.write(process.argv[1])', argument],
        { timeoutMs: 10_000 },
      );

      expect(result.stdout.toString('utf8')).toBe(argument);
    });
  });

  describe('failure', () => {
    it('should reject with the exit code and the end of stderr', async () => {
      const error = await failureOf(
        runProcess(
          NODE,
          ['-e', 'process.stderr.write("motivo da falha"); process.exit(3)'],
          { timeoutMs: 10_000 },
        ),
      );

      expect(error.exitCode).toBe(3);
      expect(error.stderrTail).toBe('motivo da falha');
      expect(error.timedOut).toBe(false);
      expect(error.message).toContain('exit code 3');
      expect(error.message).toContain('motivo da falha');
    });

    it('should keep only the end of a long stderr', async () => {
      const error = await failureOf(
        runProcess(
          NODE,
          [
            '-e',
            'process.stderr.write("x".repeat(50000) + "ULTIMA LINHA"); process.exit(1)',
          ],
          { timeoutMs: 10_000 },
        ),
      );

      expect(error.stderrTail.length).toBeLessThanOrEqual(2000);
      expect(error.stderrTail.endsWith('ULTIMA LINHA')).toBe(true);
    });

    it('should reject when the command does not exist', async () => {
      const error = await failureOf(
        runProcess('comando-que-nao-existe-streamtube', [], {
          timeoutMs: 10_000,
        }),
      );

      expect(error.exitCode).toBeNull();
      expect(error.timedOut).toBe(false);
      expect((error.cause as NodeJS.ErrnoException).code).toBe('ENOENT');
    });
  });

  describe('timeout', () => {
    it('should kill a process that runs past the timeout and leave nothing running', async () => {
      const pidFile = join(dir, 'pid');
      const startedAt = Date.now();

      const error = await failureOf(
        runProcess(
          NODE,
          [
            '-e',
            `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000)`,
          ],
          { timeoutMs: 1_000 },
        ),
      );

      expect(error.timedOut).toBe(true);
      expect(error.exitCode).toBeNull();
      expect(error.message).toContain('timeout');
      // Killed at the timeout, not after the 60 seconds the process wanted.
      expect(Date.now() - startedAt).toBeLessThan(10_000);
      const pid = Number(await readFile(pidFile, 'utf8'));
      expect(pid).toBeGreaterThan(0);
      expect(isRunning(pid)).toBe(false);
    }, 20_000);

    it('should not time out a process that finishes in time', async () => {
      const result = await runProcess(
        NODE,
        ['-e', 'setTimeout(() => process.stdout.write("pronto"), 200)'],
        { timeoutMs: 10_000 },
      );

      expect(result.stdout.toString('utf8')).toBe('pronto');
    });
  });
});
