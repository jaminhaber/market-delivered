import { directoryId, directoryPage, directoryUrl } from './admin-directory';
import { adminForm, type AdminApi } from './admin';

export type Listing = Awaited<
  ReturnType<AdminApi['admin']['produce']['query']>
>[number];
export type Farm = Awaited<
  ReturnType<AdminApi['farms']['list']['query']>
>[number];
export const categories = ['Vegetables', 'Fruit', 'Herbs'] as const;
export const units = ['lb', 'bunch', 'basket', 'each'] as const;

export function produceFilters(params: URLSearchParams) {
  const category = categories.find((value) => value === params.get('category'));
  const missingImage = !category && params.get('missingImage') === '1';
  const search = params.get('q')?.trim().slice(0, 100) || '';
  const farmId = directoryId(params.get('farmId'));
  const id = directoryId(params.get('item'));
  const { page, limit, offset } = directoryPage(params);
  const input = {
    category,
    search,
    farmId,
    missingImage,
    id,
    limit,
    offset,
  };
  const query = new URLSearchParams();
  if (id) query.set('item', id);
  if (farmId) query.set('farmId', farmId);
  if (category) query.set('category', category);
  if (missingImage) query.set('missingImage', '1');
  if (search) query.set('q', search);
  if (page > 1) query.set('page', String(page));
  const url = directoryUrl('/admin/produce', query);
  return {
    input,
    page,
    url,
    filtered: !!(category || search || farmId || missingImage || id),
  };
}

export async function listingForm(request: Request) {
  const { field } = await adminForm(request, ['produce']);
  const id = field('id');
  const expectedUpdatedAt = field('expectedUpdatedAt');
  const category = categories.find((value) => value === field('category'));
  const unit = units.find((value) => value === field('unit'));
  const draft = {
    name: field('name'),
    description: field('description'),
    farmId: field('farmId'),
    category,
    unit,
  };
  async function save(api: AdminApi['admin']) {
    const name = draft.name.trim();
    if (name.length < 2 || name.length > 150)
      throw new Error('Enter a produce name between 2 and 150 characters.');
    if (!category || !unit || !directoryId(draft.farmId))
      throw new Error('Choose a farm, category and sale unit.');
    const input = { ...draft, name, category, unit };
    return id
      ? api.updateProduce.mutate({ id, ...input, expectedUpdatedAt })
      : api.createProduce.mutate(input);
  }
  return { id, expectedUpdatedAt, draft, save };
}
export type ProduceDraft = Awaited<ReturnType<typeof listingForm>>['draft'];
