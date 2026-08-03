/**
 * AvatarsScreen — the GCO avatar library (/ads/avatars).
 *
 * Lists the caller's avatars (photo, name, voice, status) with approve/reject
 * (self-service, single-operator per the design spec) and a create form:
 * reference-photo upload (POST /ads/avatars/photo → POST /ads/avatars) plus a
 * voice picker fed by the existing /v2/voices catalog (with audio preview).
 * Only `approved` avatars can be picked into a brief (enforced server-side).
 */

import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  type AdAvatar,
  ApiError,
  type Voice,
  createAvatar,
  listAvatars,
  listVoices,
  setAvatarStatus,
  uploadAvatarPhoto,
} from './api.ts';
import { Button, EmptyState } from './components/ui.tsx';

const STATUS_TONE: Record<AdAvatar['status'], string> = {
  pending: 'var(--color-warning, #e0a800)',
  approved: 'var(--color-success, #2ea043)',
  rejected: 'var(--color-error, #d64545)',
};

function AvatarCard({
  avatar,
  onChanged,
}: {
  avatar: AdAvatar;
  onChanged: (a: AdAvatar) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(action: 'approve' | 'reject') {
    setBusy(true);
    setError(null);
    try {
      onChanged(await setAvatarStatus(avatar.id, action));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card" data-testid="avatar-card" style={{ gap: '0.5rem' }}>
      {avatar.imageUrl ? (
        <img
          src={avatar.imageUrl}
          alt={avatar.name}
          style={{
            width: '100%',
            aspectRatio: '9/16',
            objectFit: 'cover',
            borderRadius: 'var(--radius, 8px)',
            background: '#000',
          }}
        />
      ) : (
        <div
          style={{
            width: '100%',
            aspectRatio: '9/16',
            borderRadius: 'var(--radius, 8px)',
            background: '#111',
          }}
        />
      )}
      <strong>{avatar.name}</strong>
      <span className="card-subtitle" style={{ fontSize: '0.8rem' }}>
        voice: {avatar.voiceId} · {avatar.locale}
      </span>
      <span
        className="badge"
        data-testid="avatar-status"
        style={{ color: STATUS_TONE[avatar.status] }}
      >
        {avatar.status}
      </span>
      {error ? <div className="banner banner-error">{error}</div> : null}
      <div className="btn-row">
        {avatar.status !== 'approved' ? (
          <Button
            variant="primary"
            loading={busy}
            onClick={() => act('approve')}
            data-testid="avatar-approve"
          >
            Approve
          </Button>
        ) : null}
        {avatar.status !== 'rejected' ? (
          <Button
            variant="danger"
            loading={busy}
            onClick={() => act('reject')}
            data-testid="avatar-reject"
          >
            Reject
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function AvatarsScreen() {
  const navigate = useNavigate();
  const [avatars, setAvatars] = useState<AdAvatar[] | null>(null);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Create form state.
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const [gender, setGender] = useState<'female' | 'male'>('female');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([listAvatars(), listVoices().catch(() => [] as Voice[])])
      .then(([a, v]) => {
        if (cancelled) return;
        setAvatars(a);
        setVoices(v);
        if (v.length > 0) setVoiceId((cur) => cur || v[0]!.id);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : 'Failed to load');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function previewVoice() {
    const v = voices.find((x) => x.id === voiceId);
    if (v?.previewUrl) void new Audio(v.previewUrl).play().catch(() => {});
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !name.trim() || !voiceId) return;
    setBusy(true);
    setFormError(null);
    try {
      const { imageRef } = await uploadAvatarPhoto(file);
      const avatar = await createAvatar({
        name: name.trim(),
        imageRef,
        voiceId,
        gender,
        locale: voices.find((v) => v.id === voiceId)?.locale ?? 'en-US',
      });
      setAvatars((cur) => [avatar, ...(cur ?? [])]);
      setFile(null);
      setName('');
      if (fileRef.current) fileRef.current.value = '';
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Create failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="content">
      <div className="btn-row" style={{ justifyContent: 'space-between', marginBottom: '1rem' }}>
        <h1 className="card-title" style={{ margin: 0 }}>
          Avatar library
        </h1>
        <Button variant="ghost" onClick={() => navigate('/ads/briefs')} data-testid="nav-briefs">
          Ad briefs →
        </Button>
      </div>

      <form
        className="card"
        onSubmit={handleCreate}
        style={{ marginBottom: '1.5rem', gap: '0.75rem' }}
      >
        <h2 className="card-title" style={{ fontSize: '1rem' }}>
          New avatar
        </h2>
        <label className="card-subtitle" htmlFor="avatar-photo">
          Reference photo (jpeg/png/webp, ≤10 MB)
        </label>
        <input
          id="avatar-photo"
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          data-testid="avatar-photo-input"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <input
          className="input"
          placeholder="Avatar name"
          value={name}
          data-testid="avatar-name-input"
          onChange={(e) => setName(e.target.value)}
        />
        <div className="btn-row">
          <select
            className="input"
            value={voiceId}
            data-testid="avatar-voice-select"
            onChange={(e) => setVoiceId(e.target.value)}
            style={{ flex: 1 }}
          >
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} ({v.locale})
              </option>
            ))}
          </select>
          <Button type="button" variant="ghost" onClick={previewVoice}>
            ▶ Preview
          </Button>
          <select
            className="input"
            value={gender}
            onChange={(e) => setGender(e.target.value as 'female' | 'male')}
          >
            <option value="female">female</option>
            <option value="male">male</option>
          </select>
        </div>
        {formError ? <div className="banner banner-error">{formError}</div> : null}
        <Button
          type="submit"
          variant="primary"
          loading={busy}
          disabled={!file || !name.trim() || !voiceId}
          data-testid="avatar-create-button"
        >
          Create avatar
        </Button>
      </form>

      {loadError ? <div className="banner banner-error">{loadError}</div> : null}
      {avatars === null ? (
        <span className="spinner" style={{ fontSize: '1.5rem', color: 'var(--color-accent)' }} />
      ) : avatars.length === 0 ? (
        <EmptyState
          title="No avatars yet"
          body="Upload a reference photo to create your first avatar."
        />
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
            gap: '1rem',
          }}
        >
          {avatars.map((a) => (
            <AvatarCard
              key={a.id}
              avatar={a}
              onChanged={(next) =>
                setAvatars((cur) => (cur ?? []).map((x) => (x.id === next.id ? next : x)))
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
