import { spawn } from 'node:child_process';

// How much of the end of stderr an error keeps. The last lines are where
// the tools say why they failed.
const STDERR_TAIL_LENGTH = 2000;

export interface RunProcessOptions {
  /** The process is killed when it runs longer than this. */
  timeoutMs: number;
}

export interface ProcessResult {
  /** Raw bytes, because the output may be binary (an image, for example). */
  stdout: Buffer;
  stderr: string;
}

/** A command that could not start, ended with an error code or ran too long. */
export class ProcessFailedError extends Error {
  constructor(
    readonly command: string,
    /** `null` when the process did not end by itself. */
    readonly exitCode: number | null,
    /** The end of what the process wrote to stderr. */
    readonly stderrTail: string,
    readonly timedOut: boolean,
    options?: ErrorOptions,
  ) {
    super(
      timedOut
        ? `${command} was killed after exceeding its timeout`
        : `${command} failed${exitCode === null ? '' : ` with exit code ${exitCode}`}${stderrTail ? `: ${stderrTail}` : ''}`,
      options,
    );
    this.name = 'ProcessFailedError';
  }
}

/**
 * Runs a command without a shell, so the arguments reach it exactly as given,
 * and resolves with everything it wrote once it exits with code 0.
 */
export function runProcess(
  command: string,
  args: readonly string[],
  { timeoutMs }: RunProcessOptions,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL_LENGTH);
    });

    // Emitted instead of `close` when the command cannot be started at all.
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new ProcessFailedError(command, null, stderr.trim(), false, {
          cause: error,
        }),
      );
    });

    child.on('close', (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (timedOut || exitCode !== 0) {
        reject(
          new ProcessFailedError(command, exitCode, stderr.trim(), timedOut),
        );
        return;
      }
      resolve({ stdout: Buffer.concat(stdout), stderr });
    });
  });
}
