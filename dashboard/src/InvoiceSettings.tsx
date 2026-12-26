import { useState } from 'react';
import officialLogo from '../../src/assets/cosmiq-logo-light.svg';
import { api } from './api';

interface InvoiceBranding {
  name: string;
  email: string;
  details: string;
  logoData: string;
}

export function InvoiceSettings() {
  const [settings, setSettings] = useState<InvoiceBranding | null>(null);
  const [loading, setLoading] = useState(false);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  async function load() {
    if (loading || settings) return;
    setLoading(true);
    setError('');
    try {
      setSettings(await api<InvoiceBranding>('/api/invoice-settings'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load invoice settings.');
    } finally {
      setLoading(false);
    }
  }

  function change(patch: Partial<InvoiceBranding>) {
    setSaved(false);
    setError('');
    setSettings((current) => current && { ...current, ...patch });
  }

  function selectLogo(file?: File) {
    if (!file) return;
    setSaved(false);
    if (!['image/png', 'image/jpeg'].includes(file.type) || !file.size || file.size > 1_000_000) {
      setError('Choose a PNG or JPEG logo up to 1 MB.');
      return;
    }
    setReading(true);
    setError('');
    const reader = new FileReader();
    reader.onload = async () => {
      const image = new Image();
      image.src = String(reader.result);
      try {
        await image.decode();
        if (image.naturalWidth > 2048 || image.naturalHeight > 2048) {
          setError('Choose a logo up to 2048 × 2048 pixels.');
          return;
        }
        change({ logoData: image.src });
      } catch {
        setError('The selected file is not a valid image.');
      } finally {
        setReading(false);
      }
    };
    reader.onerror = () => {
      setReading(false);
      setError('Could not read the selected logo.');
    };
    reader.readAsDataURL(file);
  }

  async function save() {
    if (!settings || saving || reading) return;
    setSaving(true);
    setSaved(false);
    setError('');
    try {
      setSettings(await api<InvoiceBranding>('/api/invoice-settings', {
        method: 'PUT', body: JSON.stringify(settings),
      }));
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save invoice settings.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <details onToggle={(e) => { if (e.currentTarget.open) void load(); }} style={{ marginTop: 16, border: '1px solid var(--border-default)', padding: 14 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Invoice issuer &amp; branding</summary>
      {loading && <p className="muted small">Loading invoice settings…</p>}
      {settings && (
        <form className="form" style={{ marginTop: 14 }} onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="grid-12-8">
            <label className="field"><span>Issuer display name</span><input required disabled={saving} maxLength={255} value={settings.name} onChange={(e) => change({ name: e.target.value })} /></label>
            <label className="field"><span>Contact email</span><input required disabled={saving} type="email" maxLength={255} value={settings.email} onChange={(e) => change({ email: e.target.value })} /></label>
          </div>
          <label className="field"><span>Verified business details</span><textarea disabled={saving} maxLength={2000} rows={3} value={settings.details} onChange={(e) => change({ details: e.target.value })} placeholder="Only enter verified business information." /></label>
          <label className="field"><span>Logo (PNG or JPEG, up to 1 MB and 2048 × 2048 pixels)</span><input disabled={saving || reading} type="file" accept="image/png,image/jpeg" onChange={(e) => { selectLogo(e.target.files?.[0]); e.target.value = ''; }} /></label>
          <div className="toolbar">
            <img src={settings.logoData || officialLogo} alt="Invoice logo preview" style={{ maxWidth: 150, maxHeight: 60, objectFit: 'contain' }} />
            {settings.logoData && <button disabled={saving || reading} className="btn secondary btn-sm" type="button" onClick={() => change({ logoData: '' })}>Use official logo</button>}
            <button className="btn primary btn-sm" type="submit" disabled={saving || reading}>{saving ? 'Saving…' : 'Save invoice branding'}</button>
          </div>
          {saved && <div className="banner success">Invoice branding saved. New invoices will use this issuer snapshot.</div>}
        </form>
      )}
      {error && <div className="banner error">{error}</div>}
    </details>
  );
}
