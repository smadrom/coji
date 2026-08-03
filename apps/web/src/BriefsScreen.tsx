/**
 * BriefsScreen — the GCO ad-brief list (/ads/briefs).
 *
 * Each card: title, platform, lifecycle status and the lint outcome (error /
 * warning counts from the last save). "New brief" creates a draft with a
 * 9-row VO-table skeleton (factbase default) and navigates to the editor.
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { type AdBrief, ApiError, createBrief, listBriefs } from './api.ts';
import { Button, EmptyState } from './components/ui.tsx';

const STATUS_TONE: Record<AdBrief['status'], string> = {
  draft: 'var(--color-muted, #888)',
  lint_failed: 'var(--color-error, #d64545)',
  ready: 'var(--color-success, #2ea043)',
  in_production: 'var(--color-accent)',
  done: 'var(--color-success, #2ea043)',
};

export function newBriefSkeleton() {
  return {
    title: 'Untitled brief',
    platform: 'applovin' as const,
    balanceCents: 4200,
    lengthSeconds: 59,
    endCardSlogan: 'Play. Win. Cash out.',
    disclaimerText: 'Earnings are not guaranteed. Results may vary.',
    beats: Array.from({ length: 9 }, (_, i) => ({
      idx: i + 1,
      timeFrom: Math.round(i * 6.1 * 10) / 10,
      timeTo: Math.round((i + 1) * 6.1 * 10) / 10,
      voLine: `VO line ${i + 1}`,
      avatarAction: 'talks to camera',
      uiTemplate: 'none' as const,
    })),
  };
}

export function BriefsScreen() {
  const navigate = useNavigate();
  const [briefs, setBriefs] = useState<AdBrief[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listBriefs()
      .then((b) => {
        if (!cancelled) setBriefs(b);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Failed to load');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleNew() {
    setBusy(true);
    setError(null);
    try {
      const brief = await createBrief(newBriefSkeleton());
      navigate(`/ads/briefs/${brief.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Create failed');
      setBusy(false);
    }
  }

  return (
    <div className="content" style={{ maxWidth: '860px' }}>
      <div className="btn-row" style={{ justifyContent: 'space-between', marginBottom: '1rem' }}>
        <h1 className="card-title" style={{ margin: 0 }}>
          Ad briefs
        </h1>
        <div className="btn-row">
          <Button variant="ghost" onClick={() => navigate('/ads/avatars')}>
            Avatars →
          </Button>
          <Button variant="primary" loading={busy} onClick={handleNew} data-testid="brief-new">
            + New brief
          </Button>
        </div>
      </div>

      {error ? <div className="banner banner-error">{error}</div> : null}
      {briefs === null ? (
        <span className="spinner" style={{ fontSize: '1.5rem', color: 'var(--color-accent)' }} />
      ) : briefs.length === 0 ? (
        <EmptyState title="No briefs yet" body="Create a brief to start an ad production." />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {briefs.map((b) => {
            const violations = b.lintViolations ?? [];
            const errors = violations.filter((v) => v.severity === 'error').length;
            const warnings = violations.filter((v) => v.severity === 'warning').length;
            return (
              <button
                key={b.id}
                type="button"
                className="card"
                data-testid="brief-card"
                onClick={() => navigate(`/ads/briefs/${b.id}`)}
                style={{ textAlign: 'left', cursor: 'pointer', display: 'flex', gap: '0.25rem' }}
              >
                <div className="btn-row" style={{ justifyContent: 'space-between' }}>
                  <strong>{b.title}</strong>
                  <span className="badge" style={{ color: STATUS_TONE[b.status] }}>
                    {b.status}
                  </span>
                </div>
                <span className="card-subtitle" style={{ fontSize: '0.8rem' }}>
                  {b.platform} · {b.beats.length} beats · {b.lengthSeconds}s
                  {errors > 0 ? ` · ${errors} lint error${errors > 1 ? 's' : ''}` : ''}
                  {warnings > 0 ? ` · ${warnings} warning${warnings > 1 ? 's' : ''}` : ''}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
