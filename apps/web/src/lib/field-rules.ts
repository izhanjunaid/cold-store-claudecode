import { fieldRule, type ConfigurableFieldKey, type FieldRule } from '@coldchain/shared';
import { useWords } from '@/lib/words';
import { useContext } from 'react';
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';

const detached = new QueryClient();

/**
 * The store's rule for a form field (docs/32 section 2.10): HIDDEN, OPTIONAL or REQUIRED.
 * OPTIONAL until the settings arrive and for a store that set nothing, which is how every
 * form behaved before.
 */
export function useFieldRules(): (key: ConfigurableFieldKey) => FieldRule {
  useWords; // same settings request as the words on screen (one cache entry)
  const client = useContext(QueryClientContext);
  const { data } = useQuery(
    {
      queryKey: qk.facility.me,
      queryFn: () => apiClient<{ settings?: { field_rules?: Record<string, FieldRule> } }>('/v1/facilities/me'),
      staleTime: 5 * 60 * 1000,
      enabled: client !== undefined,
    },
    client ?? detached,
  );
  const rules = data?.settings?.field_rules;
  return (key) => fieldRule(rules, key);
}
