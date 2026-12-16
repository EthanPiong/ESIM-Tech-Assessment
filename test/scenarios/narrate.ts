/**
 * The scenario files are tests that also tell what happens, step by step.
 * Written to stdout directly: Vitest hides console.log of passing tests.
 */
export function step(title: string): void {
  process.stdout.write(`\n> ${title}\n`);
}

export function show(label: string, value: unknown): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  process.stdout.write(`    ${label.padEnd(30)} ${text}\n`);
}
