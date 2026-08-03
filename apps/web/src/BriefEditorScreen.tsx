/**
 * BriefEditorScreen — the GCO ad-brief editor (/ads/briefs/:id).
 *
 * Brief fields (platform, balance, length, end-card slogan, music track ref,
 * disclaimer) + the VO table (one row per beat: time window, exact VO line,
 * avatar action, UI insert). Save = PUT /ads/briefs/:id — the compliance lint
 * re-runs SERVER-side and the response's status + lintViolations re-render:
 * global violations in a top banner, beat-scoped ones inline under their row.
 * Briefs in in_production/done are read-only (the server locks them too).
 */

import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { type AdBeat, type AdBrief, ApiError, getBrief, updateBrief } from './api.ts';
import { Button } from './components/ui.tsx';
import { centsToDollars, dollarsToCents, reindexBeats, validateBeats } from './lib/briefBeats.ts';

const MAX_BEATS = 20;

export function BriefEditorScreen() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [brief, setBrief] = useState<AdBrief | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Editable fields (hydrated from the loaded brief).
  const [title, setTitle] = useState('');
  const [platform, setPlatform] = useState<AdBrief['platform']>('applovin');
  const [balance, setBalance] = useState('42.00');
  const [lengthSeconds, setLengthSeconds] = useState(59);
  const [endCardSlogan, setEndCardSlogan] = useState('');
  const [musicRef, setMusicRef] = useState('');
  const [disclaimerText, setDisclaimerText] = useState('');
  const [beats, setBeats] = useState<AdBeat[]>([]);

  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    getBrief(id)
      .then((b) => {
        if (cancelled) return;
        setBrief(b);
        setTitle(b.title);
        setPlatform(b.platform);
        setBalance(centsToDollars(b.balanceCents));
        setLengthSeconds(b.lengthSeconds);
        setEndCardSlogan(b.endCardSlogan);
        setMusicRef(b.musicRef ?? '');
        setDisclaimerText(b.disclaimerText);
        setBeats(b.beats);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : 'Failed to load');
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const locked = brief?.status === 'in_production' || brief?.status === 'done';
  const violations = brief?.lintViolations ?? [];
  const globalViolations = violations.filter((v) => v.beatIdx == null);
  const globalErrors = globalViolations.filter((v) => v.severity === 'error');
  const globalWarnings = globalViolations.filter((v) => v.severity === 'warning');
  const clientErrors = validateBeats(beats);

  function updateBeat(i: number, patch: Partial<AdBeat>) {
    setBeats((cur) => cur.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  }

  function addBeat() {
    setBeats((cur) => {
      const last = cur[cur.length - 1];
      const from = last ? last.timeTo : 0;
      return [
        ...cur,
        {
          idx: cur.length + 1,
          timeFrom: from,
          timeTo: from + 6,
          voLine: '',
          avatarAction: '',
          uiTemplate: 'none',
        },
      ];
    });
  }

  function removeBeat(i: number) {
    setBeats((cur) => reindexBeats(cur.filter((_, j) => j !== i)));
  }

  async function handleSave() {
    if (!id || clientErrors.length > 0) return;
    const balanceCents = dollarsToCents(balance);
    if (balanceCents == null) {
      setSaveError('Balance must be a number (dollars).');
      return;
    }
    setBusy(true);
    setSaveError(null);
    try {
      const updated = await updateBrief(id, {
        title,
        platform,
        balanceCents,
        lengthSeconds,
        endCardSlogan,
        musicRef: musicRef.trim() || null,
        disclaimerText,
        beats: reindexBeats(beats),
      });
      // The server re-linted: status + violations re-render from the response.
      setBrief(updated);
      setBeats(updated.beats);
      setSavedAt(new Date().toLocaleTimeString());
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="page">
        <div className="card">
          <div className="banner banner-error">{loadError}</div>
        </div>
      </div>
    );
  }
  if (!brief) {
    return (
      <div className="page">
        <span className="spinner" style={{ fontSize: '1.5rem', color: 'var(--color-accent)' }} />
      </div>
    );
  }

  return (
    <div className="content" style={{ maxWidth: '1100px' }}>
      <div className="btn-row" style={{ justifyContent: 'space-between', marginBottom: '1rem' }}>
        <Button variant="ghost" onClick={() => navigate('/ads/briefs')}>
          ← Briefs
        </Button>
        <span className="badge" data-testid="brief-status">
          {brief.status}
        </span>
      </div>

      {locked ? (
        <div className="banner banner-info">
          This brief is {brief.status} and is locked for edits.
        </div>
      ) : null}
      {brief.status === 'lint_failed' ? (
        <div className="banner banner-error" data-testid="lint-banner">
          The compliance lint blocks production — fix the violations below and save again.
        </div>
      ) : null}
      {globalErrors.length > 0 ? (
        <div className="banner banner-error" data-testid="violations-global">
          <ul style={{ margin: 0, paddingLeft: '1.2rem' }}>
            {globalErrors.map((v, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: server list, replaced wholesale
              <li key={i}>
                <strong>{v.rule}</strong> ({v.severity}): {v.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {globalWarnings.length > 0 ? (
        <div className="banner banner-warn" data-testid="violations-global-warn">
          <ul style={{ margin: 0, paddingLeft: '1.2rem' }}>
            {globalWarnings.map((v, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: server list, replaced wholesale
              <li key={i}>
                <strong>{v.rule}</strong> ({v.severity}): {v.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <fieldset className="card" disabled={locked} style={{ gap: '0.75rem', marginBottom: '1rem' }}>
        <div className="btn-row">
          <input
            className="input"
            style={{ flex: 2 }}
            value={title}
            data-testid="brief-title"
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Brief title"
          />
          <select
            className="input"
            value={platform}
            data-testid="brief-platform"
            onChange={(e) => setPlatform(e.target.value as AdBrief['platform'])}
          >
            <option value="applovin">applovin</option>
            <option value="google">google</option>
          </select>
          <input
            className="input"
            style={{ width: '7rem' }}
            value={balance}
            data-testid="brief-balance"
            onChange={(e) => setBalance(e.target.value)}
            placeholder="Balance $"
          />
          <input
            className="input"
            style={{ width: '6rem' }}
            type="number"
            min={10}
            max={120}
            value={lengthSeconds}
            data-testid="brief-length"
            onChange={(e) => setLengthSeconds(Number(e.target.value))}
            placeholder="Length s"
          />
        </div>
        <input
          className="input"
          value={endCardSlogan}
          data-testid="brief-slogan"
          onChange={(e) => setEndCardSlogan(e.target.value)}
          placeholder="End card slogan"
        />
        <input
          className="input"
          value={musicRef}
          data-testid="brief-music"
          onChange={(e) => setMusicRef(e.target.value)}
          placeholder="Music track ref (storage key, optional)"
        />
        <textarea
          className="input"
          rows={2}
          value={disclaimerText}
          data-testid="brief-disclaimer"
          onChange={(e) => setDisclaimerText(e.target.value)}
          placeholder="Disclaimer text"
        />
      </fieldset>

      <div className="card" style={{ marginBottom: '1rem', overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
          <thead>
            <tr style={{ textAlign: 'left', opacity: 0.7 }}>
              <th style={{ padding: '0.25rem' }}>#</th>
              <th style={{ padding: '0.25rem' }}>From</th>
              <th style={{ padding: '0.25rem' }}>To</th>
              <th style={{ padding: '0.25rem', width: '38%' }}>VO (exact line)</th>
              <th style={{ padding: '0.25rem' }}>Avatar action</th>
              <th style={{ padding: '0.25rem' }}>UI insert</th>
              <th style={{ padding: '0.25rem' }} />
            </tr>
          </thead>
          <tbody>
            {beats.map((b, i) => {
              const rowViolations = violations.filter((v) => v.beatIdx === b.idx);
              const rowErrors = clientErrors.filter((v) => v.beatIdx === b.idx);
              return (
                <tr key={b.idx} data-testid="beat-row" style={{ verticalAlign: 'top' }}>
                  <td style={{ padding: '0.25rem' }}>{b.idx}</td>
                  <td style={{ padding: '0.25rem' }}>
                    <input
                      className="input"
                      style={{ width: '4.5rem' }}
                      type="number"
                      step="0.5"
                      min={0}
                      value={b.timeFrom}
                      disabled={locked}
                      onChange={(e) => updateBeat(i, { timeFrom: Number(e.target.value) })}
                    />
                  </td>
                  <td style={{ padding: '0.25rem' }}>
                    <input
                      className="input"
                      style={{ width: '4.5rem' }}
                      type="number"
                      step="0.5"
                      min={0}
                      value={b.timeTo}
                      disabled={locked}
                      onChange={(e) => updateBeat(i, { timeTo: Number(e.target.value) })}
                    />
                  </td>
                  <td style={{ padding: '0.25rem' }}>
                    <textarea
                      className="input"
                      rows={2}
                      value={b.voLine}
                      disabled={locked}
                      data-testid="vo-line-input"
                      onChange={(e) => updateBeat(i, { voLine: e.target.value })}
                    />
                    {[
                      ...rowViolations.map((v) => ({
                        key: `${v.rule}: ${v.message}`,
                        severity: v.severity,
                        text: `${v.rule}: ${v.message}`,
                      })),
                      ...rowErrors.map((v) => ({
                        key: v.message,
                        severity: 'error' as const,
                        text: v.message,
                      })),
                    ].map((v) => (
                      <div
                        key={v.key}
                        className="card-subtitle"
                        style={{
                          color:
                            v.severity === 'warning'
                              ? 'var(--color-warning, #f0a830)'
                              : 'var(--color-error, #d64545)',
                          fontSize: '0.75rem',
                        }}
                        data-testid="beat-violation"
                      >
                        {v.severity === 'warning' ? '⚠ warning' : '✕ error'}: {v.text}
                      </div>
                    ))}
                  </td>
                  <td style={{ padding: '0.25rem' }}>
                    <input
                      className="input"
                      value={b.avatarAction}
                      disabled={locked}
                      onChange={(e) => updateBeat(i, { avatarAction: e.target.value })}
                    />
                  </td>
                  <td style={{ padding: '0.25rem' }}>
                    <select
                      className="input"
                      value={b.uiTemplate}
                      disabled={locked}
                      data-testid="ui-template-select"
                      onChange={(e) =>
                        updateBeat(i, { uiTemplate: e.target.value as AdBeat['uiTemplate'] })
                      }
                    >
                      <option value="none">none</option>
                      <option value="balance">balance</option>
                      <option value="paypal">paypal</option>
                    </select>
                  </td>
                  <td style={{ padding: '0.25rem' }}>
                    {!locked && beats.length > 1 ? (
                      <Button variant="ghost" onClick={() => removeBeat(i)}>
                        ✕
                      </Button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!locked && beats.length < MAX_BEATS ? (
          <Button variant="ghost" onClick={addBeat}>
            + Add beat
          </Button>
        ) : null}
      </div>

      {saveError ? <div className="banner banner-error">{saveError}</div> : null}
      <div className="btn-row">
        <Button
          variant="primary"
          loading={busy}
          disabled={locked || clientErrors.length > 0}
          onClick={handleSave}
          data-testid="brief-save"
        >
          Save
        </Button>
        {savedAt ? <span className="card-subtitle">Saved at {savedAt}</span> : null}
      </div>
    </div>
  );
}
