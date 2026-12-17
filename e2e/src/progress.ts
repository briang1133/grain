// Progress for the polling loops: a line is printed only when it differs from the one before, so a
// run that reports the same step for minutes shows it once rather than every few seconds.
export function printChanges(): (line: string) => void {
  let last = "";
  return (line) => {
    if (line === last) return;
    last = line;
    process.stdout.write(line);
  };
}
