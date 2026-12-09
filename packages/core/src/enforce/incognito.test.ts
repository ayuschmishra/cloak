import { describe, expect, it } from 'vitest';
import { CUSTOM_POLICY, STUDY_POLICY } from '../policy/defaults.js';
import { planFor } from '../service/enforcer.js';
import { FakeCommandRunner, FakeFileStore } from './ports.js';
import { EnforcementJournal } from './journal.js';
import { INCOGNITO_ADAPTER, IncognitoEnforcer, isDisabledValue } from './incognito.js';

function setup() {
  const runner = new FakeCommandRunner();
  const journal = new EnforcementJournal(
    new FakeFileStore(),
    '/data/enforcement.journal',
  );
  return { runner, journal, enforcer: new IncognitoEnforcer({ runner, journal }) };
}

describe('IncognitoEnforcer (B42)', () => {
  it('turns private browsing off in Edge, Chrome and Brave during an allowlist block', async () => {
    const { runner, journal, enforcer } = setup();
    runner.reply('reg query', { code: 1 });
    await enforcer.apply(planFor(STUDY_POLICY, 's1'));
    const adds = runner.matching('reg add');
    expect(adds).toHaveLength(3);
    expect(adds.join('\n')).toContain('InPrivateModeAvailability /t REG_DWORD /d 1');
    expect(adds.join('\n')).toContain('Google\\Chrome /v IncognitoModeAvailability');
    expect(adds.join('\n')).toContain(
      'BraveSoftware\\Brave /v IncognitoModeAvailability',
    );
    expect(journal.outstandingFor(INCOGNITO_ADAPTER)).not.toBeNull();
  });

  it('journals before it changes anything', async () => {
    const { runner, journal, enforcer } = setup();
    runner.reply('reg query', { code: 1 });
    runner.failWhen.push('reg add');
    await expect(enforcer.apply(planFor(STUDY_POLICY, 's1'))).rejects.toThrow();
    expect(journal.outstandingFor(INCOGNITO_ADAPTER)).not.toBeNull();
  });

  it('leaves private browsing alone outside allowlist blocks', async () => {
    const { runner, enforcer } = setup();
    await enforcer.apply(planFor(CUSTOM_POLICY, 's1'));
    expect(runner.matching('reg add')).toHaveLength(0);
  });

  it('deletes values that were absent before, and restores ones that were set', async () => {
    const { runner, journal, enforcer } = setup();
    runner.reply('reg query HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge', {
      stdout: '    InPrivateModeAvailability    REG_DWORD    0x2\r\n',
    });
    runner.reply('reg query', { code: 1 });
    await enforcer.apply(planFor(STUDY_POLICY, 's1'));
    runner.clear();
    await enforcer.restore();
    expect(runner.matching('reg add')).toEqual([
      'reg add HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge /v InPrivateModeAvailability /t REG_DWORD /d 0x2 /f',
    ]);
    expect(runner.matching('reg delete')).toHaveLength(2);
    expect(journal.outstandingFor(INCOGNITO_ADAPTER)).toBeNull();
  });

  it('keeps the first journal record across a re-apply', async () => {
    const { runner, journal, enforcer } = setup();
    runner.reply('reg query', { code: 1 });
    await enforcer.apply(planFor(STUDY_POLICY, 's1'));
    // Now the values read as Cloak's own; they must not become the "prior".
    runner.reply('reg query', {
      stdout: '    InPrivateModeAvailability    REG_DWORD    0x1\r\n',
    });
    await enforcer.apply(planFor(STUDY_POLICY, 's1'));
    const prior = journal.outstandingFor(INCOGNITO_ADAPTER)?.data['priorRegistry'];
    expect(prior).toEqual(
      expect.arrayContaining([expect.objectContaining({ data: null })]),
    );
  });

  it('reports drift when a policy value is removed mid-block', async () => {
    const { runner, enforcer } = setup();
    runner.reply('reg query', { code: 1 });
    const health = await enforcer.verify(planFor(STUDY_POLICY, 's1'));
    expect(health.healthy).toBe(false);
  });

  it('reads REG_DWORD data in hex or decimal', () => {
    expect(isDisabledValue('0x1')).toBe(true);
    expect(isDisabledValue('1')).toBe(true);
    expect(isDisabledValue('0x2')).toBe(false);
    expect(isDisabledValue(null)).toBe(false);
  });
});
