// Windows Task Scheduler helpers. Commands are printed by default; applying them needs --apply.
import path from 'node:path';

export function scheduleCommands({ nodePath = process.execPath, script, cwd, dailyTime = '06:00', tickMinutes = 30 }) {
  const q = (s) => `"${s}"`;
  const run = (args) => `${q(nodePath)} ${q(script)} ${args}`;
  const wrap = (args) => `cmd /c "cd /d ${q(cwd).replace(/"/g, '')} && ${run(args)}"`;
  return [
    { name: 'vieo-daily-run', args: ['/Create', '/F', '/SC', 'DAILY', '/ST', dailyTime, '/TN', 'vieo-daily-run', '/TR', wrap('run')] },
    { name: 'vieo-tick', args: ['/Create', '/F', '/SC', 'MINUTE', '/MO', String(tickMinutes), '/TN', 'vieo-tick', '/TR', wrap('tick')] },
  ];
}
export const defaultScript = (root) => path.join(root, 'vieo.mjs');
