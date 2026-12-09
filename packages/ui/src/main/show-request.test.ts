import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { SHOW_REQUEST_FILE, pidsFromTasklist, showRequestPath } from './show-request.js';

describe('pidsFromTasklist', () => {
  it('reads the pid column of each CSV row', () => {
    const out =
      '"Cloak.exe","1234","Console","1","85,432 K"\r\n' +
      '"Cloak.exe","5678","Console","1","12,004 K"\r\n';
    expect(pidsFromTasklist(out)).toEqual([1234, 5678]);
  });

  it('returns nothing when no process matches', () => {
    expect(
      pidsFromTasklist('INFO: No tasks are running which match the specified criteria.\r\n'),
    ).toEqual([]);
  });
});

describe('showRequestPath', () => {
  it('lives in the app-data folder', () => {
    expect(showRequestPath('/data')).toBe(join('/data', SHOW_REQUEST_FILE));
  });
});
