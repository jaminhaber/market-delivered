import { adminForm, type AdminApi } from './admin';

type Admin = AdminApi['admin'];
export type Member = Awaited<ReturnType<Admin['users']['query']>>[number];
export type Invitation = Awaited<
  ReturnType<Admin['invitations']['query']>
>[number];

export const views = {
  all: 'All users',
  customers: 'Customers only',
  drivers: 'Drivers',
  admins: 'Admins',
  invitations: 'Invitations',
};
export const driverStatuses = {
  pending: 'Pending review',
  approved: 'Approved',
  suspended: 'Suspended',
};
export const invitationStatuses = {
  pending: 'Pending',
  accepted: 'Accepted',
  expired: 'Expired',
  revoked: 'Revoked',
};
export const roles = {
  customer: 'Customer',
  driver: 'Driver',
  network_admin: 'Administrator',
};
export const notices = {
  invite: 'Invitation email sent.',
  'revoke-invite': 'Invitation revoked.',
  contact: 'Contact details saved.',
  'add-driver':
    'Driver access added. A driver phone and vehicle are required to claim orders.',
  approved: 'Driver approved.',
  suspended:
    'Driver suspended. Customer and administrator access are unchanged.',
  'grant-admin': 'Administrator access granted.',
  'remove-admin': 'Administrator access removed.',
};
function key<T extends object>(options: T, value: string | null) {
  return value && Object.hasOwn(options, value)
    ? (value as keyof T)
    : undefined;
}

export function directoryFilters(params: URLSearchParams) {
  const view = key(views, params.get('view')) ?? 'all';
  const search = params.get('q')?.trim().slice(0, 254) || '';
  const limit = 25;
  const requestedPage = Number(params.get('page'));
  const page =
    Number.isInteger(requestedPage) &&
    requestedPage > 0 &&
    (requestedPage - 1) * limit <= 1_000_000
      ? requestedPage
      : 1;
  const offset = (page - 1) * limit;
  const driverStatus =
    view === 'drivers' ? key(driverStatuses, params.get('status')) : undefined;
  const invitationStatus =
    view === 'invitations'
      ? key(invitationStatuses, params.get('status'))
      : undefined;
  const status = driverStatus || invitationStatus;
  const query = new URLSearchParams();
  if (view !== 'all') query.set('view', view);
  if (search) query.set('q', search);
  if (status) query.set('status', status);
  if (offset) query.set('page', String(page));
  function url(changes: Record<string, string> = {}) {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    return '/admin/users' + (next.size ? '?' + next : '') + '#admin-heading';
  }
  return {
    view,
    search,
    limit,
    offset,
    page,
    driverStatus,
    invitationStatus,
    status,
    url,
    notice: key(notices, params.get('done')),
  };
}

export async function userAction(request: Request) {
  const { intent, field, form } = await adminForm(
    request,
    Object.keys(notices),
  );
  const userId = field('userId');
  async function save(api: Admin) {
    switch (intent) {
      case 'invite': {
        const role = key(roles, field('role'));
        if (!role) throw new Error('Choose a valid access level.');
        await api.emailInvite.mutate({ email: field('email'), role });
        break;
      }
      case 'revoke-invite':
        await api.revokeInvite.mutate({ id: field('id') });
        break;
      case 'contact':
        await api.updateUserContact.mutate({
          userId,
          phone: field('phone'),
          previousPhone: field('previousPhone'),
          driver: form.has('driverPhone')
            ? {
                phone: field('driverPhone'),
                previousPhone: field('previousDriverPhone'),
                vehicle: field('vehicle'),
                previousVehicle: field('previousVehicle'),
              }
            : undefined,
        });
        break;
      case 'add-driver':
        await api.addDriver.mutate({ userId });
        break;
      case 'approved':
      case 'suspended':
        await api.reviewDriver.mutate({ userId, status: intent });
        break;
      case 'grant-admin':
      case 'remove-admin':
        await api.setAdminAccess.mutate({
          userId,
          enabled: intent === 'grant-admin',
        });
        break;
    }
  }
  return { intent, userId, field, save };
}
