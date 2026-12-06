import { describe, expect, it } from 'vitest';
import {
  SIGN_IN_TASK_PREFIX,
  isSignInTaskName,
  signInTaskName,
} from './sign-in-task-name.js';

describe('signInTaskName', () => {
  it('names the task after the account, keeping it a valid task name', () => {
    expect(signInTaskName('DESKTOP-1\\ayush')).toBe('Cloak-Interface-DESKTOP-1_ayush');
    expect(signInTaskName('WORK\\Jane Doe')).toBe('Cloak-Interface-WORK_Jane_Doe');
    expect(signInTaskName('PC\\josé')).toBe('Cloak-Interface-PC_josé');
  });

  it('gives two accounts two tasks', () => {
    expect(signInTaskName('PC\\a')).not.toBe(signInTaskName('PC\\b'));
  });

  it('still produces a name from an empty or all-symbol account', () => {
    expect(signInTaskName('')).toBe(`${SIGN_IN_TASK_PREFIX}-user`);
    expect(signInTaskName('\\')).toBe(`${SIGN_IN_TASK_PREFIX}-user`);
  });
});

describe('isSignInTaskName', () => {
  it('recognises Cloak’s own, as schtasks prints them', () => {
    expect(isSignInTaskName('\\Cloak-Interface-PC_ayush')).toBe(true);
    expect(isSignInTaskName(signInTaskName('PC\\ayush'))).toBe(true);
  });

  it('leaves everything else alone', () => {
    expect(isSignInTaskName('\\Cloak-Watchdog')).toBe(false);
    expect(isSignInTaskName('\\Cloak-Interface')).toBe(false);
    expect(isSignInTaskName('\\Vendor\\Cloak-Interface-PC_ayush')).toBe(false);
    expect(isSignInTaskName('\\Microsoft\\Windows\\Defrag\\ScheduledDefrag')).toBe(false);
  });
});
