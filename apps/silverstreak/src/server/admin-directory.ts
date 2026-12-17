const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function directoryId(value: string | null) {
  return value && uuid.test(value) ? value.toLowerCase() : undefined;
}

export function directoryPage(params: URLSearchParams, limit = 25) {
  const requested = Number(params.get('page'));
  const page =
    Number.isInteger(requested) &&
    requested > 0 &&
    (requested - 1) * limit <= 1_000_000
      ? requested
      : 1;
  return { page, limit, offset: (page - 1) * limit };
}

export function directoryUrl(
  path:
    | '/admin/farms'
    | '/admin/produce'
    | '/admin/users'
    | '/admin/orders'
    | '/admin/markets'
    | '/admin/inventory'
    | '/admin/jobs',
  query: URLSearchParams,
) {
  return (changes: Record<string, string> = {}) => {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    return path + (next.size ? '?' + next : '') + '#admin-heading';
  };
}

export function directoryCount(total: number, limit: number, offset: number) {
  return total > limit
    ? `${offset + 1}–${Math.min(offset + limit, total)} of ${total}`
    : String(total);
}
