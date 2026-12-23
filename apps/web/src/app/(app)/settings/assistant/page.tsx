'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { FacilityResponseType } from '@coldchain/shared';
import { apiClient } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { PageHeader } from '@/components/layout/page-header';
import { PageSkeleton } from '@/components/page-skeleton';
import { useWords } from '@/lib/words';

/** What leaves the store when Help is on (docs/33): exactly what the scrub guarantees, no more. */
const EXPLANATION =
  'When this is on, questions typed into Help are sent to a free AI service and to the ColdChain developer. Names this store has on record (clients, staff, drivers, markas) and numbers are removed first. A name spelled differently from your records, a two-letter name, a name that is also an everyday word, or an amount written in words, is not removed. Store records are never sent.';

export default function AssistantSettingsPage() {
  const { t } = useWords();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [code, setCode] = useState('');
  const [codeSet, setCodeSet] = useState(false);

  useEffect(() => {
    apiClient<FacilityResponseType>('/v1/facilities/me')
      .then((f) => {
        setEnabled(f.settings.assistant?.enabled ?? false);
        setCodeSet(f.settings.assistant?.relay_token_set ?? false);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Load failed'))
      .finally(() => setLoading(false));
  }, []);

  async function save() {
    const typed = code.trim();
    if (enabled && !codeSet && !typed) {
      setProblem('Enter the connection code first.');
      return;
    }
    setProblem(null);
    setSaving(true);
    try {
      const updated = await apiClient<FacilityResponseType>('/v1/facilities/me', {
        method: 'PATCH',
        body: { settings: { assistant: { enabled, ...(typed ? { relay_token: typed } : {}) } } },
      });
      setCodeSet(updated.settings.assistant?.relay_token_set ?? codeSet);
      setCode('');
      toast.success(t('Help settings saved'));
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <PageSkeleton />;

  return (
    <div className="space-y-4">
      <PageHeader title={t('Help assistant')} description={t('Answers questions about ColdChain in English, Urdu and Roman Urdu.')} />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t('Help assistant')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t(EXPLANATION)}</p>
          <div className="flex items-center gap-3">
            <Switch id="assistant-enabled" checked={enabled} onCheckedChange={setEnabled} aria-label={t('Help assistant on')} />
            <Label htmlFor="assistant-enabled">{t('Help assistant on')}</Label>
          </div>
          <div className="max-w-sm">
            <Label htmlFor="assistant-code" className="mb-1.5 block">
              {t('Connection code')}
            </Label>
            <Input
              id="assistant-code"
              type="password"
              autoComplete="off"
              value={code}
              placeholder={codeSet ? t('Saved') : ''}
              onChange={(e) => setCode(e.target.value)}
            />
            <p className="mt-1 text-xs text-muted-foreground">{t('Given by the ColdChain developer. Leave empty to keep the saved code.')}</p>
          </div>
          {problem && <p className="text-sm text-destructive">{t(problem)}</p>}
          <Button onClick={save} disabled={saving}>
            {t('Save')}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
