import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isPidAlive } from './relaunch.ts';
import { isPidMatchingCommand } from './service.ts';

export interface DevLeaseRecord {
  pid: number;
  token: string;
  startedAt: number;
  cwd?: string;
}

export interface DevStandbyRecord {
  prodPid: number;
  leasePid: number;
  token: string;
  enteredAt: number;
}

export interface DevLeaseCheckOptions {
  verifyCommand?: boolean;
  expectedPattern?: RegExp;
  cleanupStale?: boolean;
  preloadedLease?: DevLeaseRecord;
  isPidAliveFn?: (pid: number) => boolean;
  isPidCommandMatchFn?: (pid: number, pattern: RegExp) => boolean;
}

const DEFAULT_DEV_COMMAND_RE = /dev\.mjs/i;

function writeJsonAtomic(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpFile, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // Ignore temporary file cleanup errors.
    }
    throw err;
  }
}

export function readDevLease(leaseFile: string): DevLeaseRecord | null {
  try {
    if (!fs.existsSync(leaseFile)) return null;
    const raw = JSON.parse(fs.readFileSync(leaseFile, 'utf8')) as Partial<DevLeaseRecord>;
    if (
      !raw ||
      typeof raw !== 'object' ||
      typeof raw.pid !== 'number' ||
      !Number.isInteger(raw.pid) ||
      raw.pid <= 0 ||
      typeof raw.token !== 'string' ||
      raw.token.length === 0
    ) {
      return null;
    }
    return {
      pid: raw.pid,
      token: raw.token,
      startedAt: typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) ? raw.startedAt : 0,
      ...(typeof raw.cwd === 'string' && raw.cwd ? { cwd: raw.cwd } : {}),
    };
  } catch {
    return null;
  }
}

export function releaseDevLease(leaseFile: string, expectedToken?: string): boolean {
  try {
    if (!fs.existsSync(leaseFile)) return false;
    if (expectedToken !== undefined) {
      const current = readDevLease(leaseFile);
      if (current && current.token !== expectedToken) return false;
    }
    fs.unlinkSync(leaseFile);
    return true;
  } catch {
    return false;
  }
}

export function isDevLeaseActive(
  leaseFile: string,
  options?: DevLeaseCheckOptions
): DevLeaseRecord | null {
  const lease = options?.preloadedLease ?? readDevLease(leaseFile);
  if (!lease) return null;

  const checkAlive = options?.isPidAliveFn ?? isPidAlive;
  if (!checkAlive(lease.pid)) {
    if (options?.cleanupStale) {
      releaseDevLease(leaseFile, lease.token);
    }
    return null;
  }

  if (options?.verifyCommand !== false) {
    const checkCommand = options?.isPidCommandMatchFn ?? isPidMatchingCommand;
    const pattern = options?.expectedPattern ?? DEFAULT_DEV_COMMAND_RE;
    if (!checkCommand(lease.pid, pattern)) {
      if (options?.cleanupStale) {
        releaseDevLease(leaseFile, lease.token);
      }
      return null;
    }
  }

  return lease;
}

export function acquireDevLease(
  leaseFile: string,
  options?: {
    pid?: number;
    token?: string;
    cwd?: string;
    nowMs?: number;
    verifyCommand?: boolean;
    expectedPattern?: RegExp;
    isPidAliveFn?: (pid: number) => boolean;
    isPidCommandMatchFn?: (pid: number, pattern: RegExp) => boolean;
  }
): { ok: true; lease: DevLeaseRecord } | { ok: false; existing: DevLeaseRecord } {
  const pid = options?.pid ?? process.pid;
  const existing = isDevLeaseActive(leaseFile, {
    verifyCommand: options?.verifyCommand ?? true,
    expectedPattern: options?.expectedPattern,
    cleanupStale: true,
    isPidAliveFn: options?.isPidAliveFn,
    isPidCommandMatchFn: options?.isPidCommandMatchFn,
  });
  if (existing && existing.pid !== pid) {
    return { ok: false, existing };
  }

  const lease: DevLeaseRecord = {
    pid,
    token: options?.token ?? crypto.randomUUID(),
    startedAt: options?.nowMs ?? Date.now(),
    ...(options?.cwd ? { cwd: options.cwd } : {}),
  };
  writeJsonAtomic(leaseFile, lease);
  return { ok: true, lease };
}

export function readDevStandby(standbyFile: string): DevStandbyRecord | null {
  try {
    if (!fs.existsSync(standbyFile)) return null;
    const raw = JSON.parse(fs.readFileSync(standbyFile, 'utf8')) as Partial<DevStandbyRecord>;
    if (
      !raw ||
      typeof raw !== 'object' ||
      typeof raw.prodPid !== 'number' ||
      !Number.isInteger(raw.prodPid) ||
      raw.prodPid <= 0 ||
      typeof raw.leasePid !== 'number' ||
      !Number.isInteger(raw.leasePid) ||
      raw.leasePid <= 0 ||
      typeof raw.token !== 'string' ||
      raw.token.length === 0
    ) {
      return null;
    }
    return {
      prodPid: raw.prodPid,
      leasePid: raw.leasePid,
      token: raw.token,
      enteredAt: typeof raw.enteredAt === 'number' && Number.isFinite(raw.enteredAt) ? raw.enteredAt : 0,
    };
  } catch {
    return null;
  }
}

export function writeDevStandby(standbyFile: string, record: DevStandbyRecord): void {
  writeJsonAtomic(standbyFile, record);
}

export function removeDevStandby(standbyFile: string, expectedProdPid?: number): boolean {
  try {
    if (!fs.existsSync(standbyFile)) return false;
    if (expectedProdPid !== undefined) {
      const current = readDevStandby(standbyFile);
      if (current && current.prodPid !== expectedProdPid) return false;
    }
    fs.unlinkSync(standbyFile);
    return true;
  } catch {
    return false;
  }
}

export function isDevStandbyAcked(
  standbyFile: string,
  lease: Pick<DevLeaseRecord, 'pid' | 'token'>,
  expectedProdPid?: number | null,
  options?: { isPidAliveFn?: (pid: number) => boolean }
): DevStandbyRecord | null {
  const rec = readDevStandby(standbyFile);
  if (!rec) return null;
  if (rec.token !== lease.token || rec.leasePid !== lease.pid) return null;
  if (expectedProdPid !== undefined && expectedProdPid !== null && rec.prodPid !== expectedProdPid) {
    return null;
  }
  const checkAlive = options?.isPidAliveFn ?? isPidAlive;
  if (!checkAlive(rec.prodPid)) return null;
  return rec;
}

export async function waitForDevStandbyAck(params: {
  standbyFile: string;
  lease: Pick<DevLeaseRecord, 'pid' | 'token'>;
  prodPid: number;
  timeoutMs?: number;
  pollIntervalMs?: number;
  isPidAliveFn?: (pid: number) => boolean;
}): Promise<{ status: 'acked'; standby: DevStandbyRecord } | { status: 'prod-exited' } | { status: 'timeout' }> {
  const timeoutMs = params.timeoutMs ?? 2500;
  const pollIntervalMs = params.pollIntervalMs ?? 50;
  const checkAlive = params.isPidAliveFn ?? isPidAlive;

  const inspect = (): { status: 'acked'; standby: DevStandbyRecord } | { status: 'prod-exited' } | null => {
    const standby = isDevStandbyAcked(params.standbyFile, params.lease, params.prodPid, {
      isPidAliveFn: checkAlive,
    });
    if (standby) return { status: 'acked', standby };
    if (!checkAlive(params.prodPid)) return { status: 'prod-exited' };
    return null;
  };

  const immediate = inspect();
  if (immediate) return immediate;

  return new Promise((resolve) => {
    let settled = false;
    let watcher: fs.FSWatcher | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (
      result: { status: 'acked'; standby: DevStandbyRecord } | { status: 'prod-exited' } | { status: 'timeout' }
    ) => {
      if (settled) return;
      settled = true;
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      try {
        watcher?.close();
      } catch {}
      resolve(result);
    };

    const tick = () => {
      const res = inspect();
      if (res) finish(res);
    };

    try {
      const dir = path.dirname(params.standbyFile);
      const targetName = path.basename(params.standbyFile);
      fs.mkdirSync(dir, { recursive: true });
      watcher = fs.watch(dir, (_event, filename) => {
        if (!filename || String(filename) === targetName) {
          tick();
        }
      });
      watcher.on('error', () => {
        try {
          watcher?.close();
        } catch {}
        watcher = null;
      });
    } catch {
      // Fall back to interval polling when fs.watch is unavailable.
    }

    pollTimer = setInterval(tick, pollIntervalMs);
    timeoutTimer = setTimeout(() => {
      const finalCheck = inspect();
      finish(finalCheck ?? { status: 'timeout' });
    }, timeoutMs);
  });
}
