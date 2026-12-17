import { adminForm, type AdminApi } from './admin';
import { directoryId, directoryPage, directoryUrl } from './admin-directory';

export type Farm = Awaited<
  ReturnType<AdminApi['admin']['farms']['query']>
>[number];
export const farmViews = {
  all: 'All farms',
  active: 'Active',
  inactive: 'Inactive',
  empty: 'No produce',
  missingPhone: 'Missing phone',
};

export function farmFilters(params: URLSearchParams) {
  const requested = params.get('view');
  const view =
    requested && Object.hasOwn(farmViews, requested)
      ? (requested as keyof typeof farmViews)
      : 'all';
  const search = params.get('q')?.trim().slice(0, 150) || '';
  const id = directoryId(params.get('farmId'));
  const { page, limit, offset } = directoryPage(params);
  const query = new URLSearchParams();
  if (id) query.set('farmId', id);
  if (view !== 'all') query.set('view', view);
  if (search) query.set('q', search);
  if (offset) query.set('page', String(page));
  return {
    input: { view, search, id, limit, offset },
    page,
    filtered: !!(search || id || view !== 'all'),
    url: directoryUrl('/admin/farms', query),
  };
}

export async function farmForm(request: Request) {
  const { field } = await adminForm(request, ['farm']);
  const id = field('id');
  const expectedVersion = field('expectedVersion');
  const status = field('status');
  const draft = {
    name: field('name').trim(),
    location: field('location').trim(),
    contactPhone: field('contactPhone').trim(),
    notes: field('notes').trim(),
    active: status === 'active',
  };
  async function save(api: AdminApi['admin']) {
    if (draft.name.length < 2 || draft.name.length > 150)
      throw new Error('Enter a farm name between 2 and 150 characters.');
    if (draft.location.length < 2 || draft.location.length > 500)
      throw new Error('Enter a location between 2 and 500 characters.');
    if (draft.contactPhone.length > 30 || draft.notes.length > 1000)
      throw new Error(
        'Use up to 30 characters for the phone and 1,000 for notes.',
      );
    if (status !== 'active' && status !== 'inactive')
      throw new Error('Choose a farm status.');
    if (!id) return api.createFarm.mutate(draft);
    if (!directoryId(id) || !expectedVersion)
      throw new Error('Reopen this farm to load its latest details.');
    return api.updateFarm.mutate({ id, expectedVersion, ...draft });
  }
  return { id, expectedVersion, draft, save };
}
export type FarmDraft = Awaited<ReturnType<typeof farmForm>>['draft'];
