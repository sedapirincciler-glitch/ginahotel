/**
 * Roles and permissions (ADR-006). A role is per hotel: the same person can be owner of one hotel and consultant of another.
 *
 *   owner       hotel owner: everything; ONLY the owner approves the budget (VER-02)
 *   consultant  GinaHotel team (Cenk): prepares budgets, sees reports, cannot approve
 *   staff       reception, housekeeping: reservations, folio, closing a room for maintenance; no prices, reports or budgets
 *
 * A GinaHotel platform admin (app_user.is_platform_admin) also creates hotels, adds members and resets 2FA.
 * Their access to hotel data still comes through membership (they join hotels they create as consultant).
 */
export type Role = 'owner' | 'staff' | 'consultant';
export const ROLES: Role[] = ['owner', 'staff', 'consultant'];

export type Action =
  | 'budget.read' | 'budget.edit' | 'budget.approve'
  | 'reports.financial'
  | 'reservations.read' | 'reservations.write' | 'folio.write'
  | 'pms.setup' | 'rooms.close'
  | 'members.read' | 'members.manage'
  | 'modules.manage'
  | 'tasks.read' | 'tasks.write';

const MATRIX: Record<Action, Role[]> = {
  'budget.read': ['owner', 'consultant'],
  'budget.edit': ['owner', 'consultant'],
  'budget.approve': ['owner'],
  'reports.financial': ['owner', 'consultant'],
  'reservations.read': ['owner', 'consultant', 'staff'],
  'reservations.write': ['owner', 'consultant', 'staff'],
  'folio.write': ['owner', 'consultant', 'staff'],
  'pms.setup': ['owner', 'consultant'],            // room types, rooms, rate plans, prices and restrictions
  'rooms.close': ['owner', 'consultant', 'staff'], // out-of-order / maintenance (housekeeping)
  'members.read': ['owner', 'consultant'],
  'members.manage': ['owner', 'consultant'],
  'modules.manage': ['owner', 'consultant'],      // turn modules on and off (ADR-014)
  'tasks.read': ['owner', 'consultant', 'staff'],  // tasks and housekeeping (ADR-015)
  'tasks.write': ['owner', 'consultant', 'staff'],
};

export function isAllowed(role: Role | undefined, action: Action): boolean {
  return role != null && MATRIX[action].includes(role);
}

/** Who may assign which role: owner and consultant add staff; only an owner or a platform admin adds owners and consultants. */
export function canAssignRole(assigner: { role?: Role; isPlatformAdmin: boolean }, role: Role): boolean {
  if (assigner.isPlatformAdmin) return true;
  if (assigner.role === 'owner') return true;
  if (assigner.role === 'consultant') return role === 'staff';
  return false;
}

export function permissionTable(): Record<Action, Role[]> {
  return structuredClone(MATRIX);
}
