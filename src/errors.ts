/** One refusal wording for every failure a caller can act on: what happened, then the next action. */
export class Problem extends Error {
  readonly code: string;
  readonly nextAction: string;
  readonly details: string[] | undefined;
  constructor(code: string, message: string, nextAction: string, details?: string[]) {
    super(message);
    this.name = 'Problem';
    this.code = code;
    this.nextAction = nextAction;
    this.details = details;
  }
  sentence(): string {
    return `${this.message.replace(/\.$/, '')}. ${this.nextAction}`;
  }
  structured(): Record<string, unknown> {
    const problem: Record<string, unknown> = { code: this.code, message: this.message, nextAction: this.nextAction };
    if (this.details !== undefined && this.details.length > 0) problem['details'] = this.details;
    return { ok: false, problem };
  }
}

export function isProblem(error: unknown): error is Problem {
  return error instanceof Problem;
}

export function toProblem(error: unknown): Problem {
  if (isProblem(error)) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new Problem('internal', `Unexpected failure: ${message}`, 'Retry once; if it repeats, report the message to the project owner.');
}
