import type { Role } from '@shared/api-types';

/** One row of GET /api/users (mirrors `UserAdminRow` in src/worker/routes/users.ts). */
export interface UserAdminRow {
  id: number;
  email: string;
  name: string | null;
  role: Role;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  deactivatedAt: string | null;
}

export const ROLE_LABEL: Record<Role, string> = { sysad: 'Sysad', admin: 'Admin', user: 'User' };

/** Client mirror of the server rule (the server enforces it). */
export function canManage(me: { id: number; role: Role }, target: { id: number; role: Role }) {
  if (target.role === 'sysad' || target.id === me.id) return false;
  if (me.role === 'sysad') return true;
  return me.role === 'admin' && target.role === 'user';
}
