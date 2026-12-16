/** A plain text table for script output: a header row and aligned columns. */
export function renderTable(
  rows: Record<string, unknown>[],
  columns: string[],
): string {
  if (rows.length === 0) return '(none)\n';
  const cells = rows.map((row) =>
    columns.map((column) => formatCell(row[column])),
  );
  const widths = columns.map((column, index) =>
    Math.max(column.length, ...cells.map((line) => line[index].length)),
  );
  const render = (values: string[]) =>
    values
      .map((value, index) => value.padEnd(widths[index]))
      .join('  ')
      .trimEnd();
  return (
    [
      render(columns),
      render(widths.map((width) => '-'.repeat(width))),
      ...cells.map(render),
    ].join('\n') + '\n'
  );
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '-';
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'object'
    ? JSON.stringify(value)
    : String(value as string | number | boolean);
}
