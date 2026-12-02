'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface TemplateSummary {
  id: string;
  name: string;
  description: string;
  points: string[];
  goods: string[];
  rooms: number;
  rate_plans: string[];
}
interface TemplateList {
  can_apply: boolean;
  templates: TemplateSummary[];
}
interface ApplyReport {
  goods: { name: string; status: 'created' | 'updated' | 'kept' }[];
  rooms: { name: string; status: string }[];
  rate_plans: { name: string; status: string }[];
  service_charges: { name: string; status: string }[];
}

const STATUS = { created: 'added', updated: 'set to the template', kept: 'already there, left as it is' } as const;

/**
 * "Start from a template" (docs/32 Stage 9). Shown only while the store has stored no goods
 * and posted nothing: a template sets up a new store and never rewrites a working one.
 */
export function StoreTemplates({ onApplied }: { onApplied: () => void }) {
  const [list, setList] = useState<TemplateList | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<{ name: string; data: ApplyReport } | null>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    apiClient<TemplateList>('/v1/setup/templates')
      .then(setList)
      .catch(() => setList(null));
  }, []);

  if (!list?.can_apply && !report) return null;

  async function apply(t: TemplateSummary) {
    setBusy(t.id);
    try {
      const data = await apiClient<ApplyReport>(`/v1/setup/templates/${t.id}/apply`, { method: 'POST' });
      setReport({ name: t.name, data });
      queryClient.invalidateQueries({ queryKey: qk.facility.me });
      toast.success(`${t.name}: set up. Check the prices before the first arrival.`);
      onApplied();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The template could not be applied');
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Start from a template</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          A new store can start from the kind of store it is most like. The template fills in the settings, the goods and
          their units, the rooms, the rent and the charges. Prices in a template are examples: change them to yours. This is
          offered only until the first goods are stored.
        </p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {list?.templates.map((t) => (
            <div key={t.id} className="flex flex-col rounded-md border p-3 text-sm" data-testid={`template-${t.id}`}>
              <p className="font-medium">{t.name}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t.description}</p>
              <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs">
                {t.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              <Button className="mt-3 self-start" size="sm" variant="outline" disabled={busy !== null || !list.can_apply} onClick={() => apply(t)}>
                {busy === t.id ? 'Setting up…' : `Use “${t.name}”`}
              </Button>
            </div>
          ))}
        </div>
        {report && (
          <div className="rounded-md bg-muted/50 p-3 text-sm" data-testid="template-report">
            <p className="font-medium">{report.name}: done.</p>
            <ul className="mt-1 space-y-0.5 text-xs">
              {report.data.goods.map((g) => (
                <li key={g.name}>
                  Goods {g.name}: {STATUS[g.status]}
                </li>
              ))}
              <li>
                Rooms: {report.data.rooms.filter((r) => r.status === 'created').length} added
                {report.data.rooms.some((r) => r.status === 'kept') ? `, ${report.data.rooms.filter((r) => r.status === 'kept').length} already there` : ''}
              </li>
              <li>Rent plans: {report.data.rate_plans.map((p) => p.name).join(', ')}</li>
              {report.data.service_charges.length > 0 && <li>Charges: {report.data.service_charges.map((c) => c.name).join(', ')}</li>}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
