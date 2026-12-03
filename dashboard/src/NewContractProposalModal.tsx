import { useEffect, useState } from 'react';
import { api } from './api';
import type { ProposalTemplateSettingsData } from './ProposalSettingsModal';
import { SignaturePad } from './SignaturePad';

interface IntakeItem {
  id: number;
  session_id: string;
  channel: string;
  external_user_id: string;
  company_name: string;
  company_size: string;
  current_tools: string;
  service_name: string;
  email?: string;
  contact_person?: string;
}

function detectEmailFromLead(lead: IntakeItem): string {
  const candidates = [lead.email, lead.external_user_id, lead.company_name, lead.current_tools];
  for (const val of candidates) {
    if (!val) continue;
    const match = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(val);
    if (match) return match[0].trim();
  }
  return '';
}

interface NewContractProposalModalProps {
  onClose: () => void;
  onSaved: () => void;
}

interface CustomSection {
  heading: string;
  content: string;
}

interface PhaseRow {
  phase: string;
  activities: string;
  timeline: string;
}

interface PaymentRow {
  milestone: string;
  trigger: string;
  amount: string;
  due: string;
}

interface ProposalDraftResponse {
  scopeOfProject: string;
  phasesAndTimeline: string;
  phasesTable: PhaseRow[];
  paymentSchedules: string;
  paymentsTable: PaymentRow[];
  successMetrics: string;
  ongoingCost: string;
  supportAndWarranty: string;
  dataPrivacy: string;
  customSections: CustomSection[];
}

function rowHasContent(row: object): boolean {
  return Object.values(row).some((value) => typeof value === 'string' && value.trim() !== '');
}

function TableEditor<T extends object>({
  label,
  columns,
  rows,
  blankRow,
  onChange,
}: {
  label: string;
  columns: Array<{ key: keyof T & string; label: string }>;
  rows: T[];
  blankRow: T;
  onChange: (rows: T[]) => void;
}) {
  const cellValue = (row: T, key: string): string => {
    const value = (row as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : '';
  };

  return (
    <div className="proposal-table-editor">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span className="muted small">{label}</span>
        <div className="toolbar">
          <button type="button" className="btn btn-sm secondary" onClick={() => onChange([...rows, { ...blankRow }])}>
            + Add row
          </button>
          {rows.length > 0 && (
            <button type="button" className="btn btn-sm secondary" onClick={() => onChange([])}>
              Clear table
            </button>
          )}
        </div>
      </div>
      {rows.length > 0 && (
        <div className="proposal-table-scroll">
          <table className="proposal-table">
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column.key}>{column.label}</th>
                ))}
                <th aria-label="Remove row" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {columns.map((column) => (
                    <td key={column.key}>
                      <input
                        type="text"
                        value={cellValue(row, column.key)}
                        onChange={(e) => {
                          const next = rows.slice();
                          next[rowIndex] = { ...next[rowIndex], [column.key]: e.target.value } as T;
                          onChange(next);
                        }}
                      />
                    </td>
                  ))}
                  <td>
                    <button
                      type="button"
                      className="banner-close"
                      aria-label={`Remove row ${rowIndex + 1}`}
                      onClick={() => onChange(rows.filter((_, index) => index !== rowIndex))}
                    >
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function NewContractProposalModal({ onClose, onSaved }: NewContractProposalModalProps) {
  const [intakes, setIntakes] = useState<IntakeItem[]>([]);
  const [leadMode, setLeadMode] = useState<'existing' | 'custom'>('existing');
  const [selectedIntakeId, setSelectedIntakeId] = useState('');

  // Company & Lead fields
  const [ourCompanyName, setOurCompanyName] = useState('Cosmiq OS');
  const [ourCompanyDetails, setOurCompanyDetails] = useState('');
  const [clientCompany, setClientCompany] = useState('');
  const [clientName, setClientName] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [clientDesignation, setClientDesignation] = useState('Director');
  const [channel, setChannel] = useState('direct');
  const [proposalDate, setProposalDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [status, setStatus] = useState<'pending' | 'sent' | 'accepted' | 'rejected'>('pending');

  // Optional sections (in user-specified order)
  const [scopeOfProject, setScopeOfProject] = useState('');
  const [phasesAndTimeline, setPhasesAndTimeline] = useState('');
  const [paymentSchedules, setPaymentSchedules] = useState('');
  const [successMetrics, setSuccessMetrics] = useState('');
  const [ongoingCost, setOngoingCost] = useState('');
  const [supportAndWarranty, setSupportAndWarranty] = useState('');
  const [dataPrivacy, setDataPrivacy] = useState('');

  // AI-assisted drafting
  const [aiBrief, setAiBrief] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  const [phasesTable, setPhasesTable] = useState<PhaseRow[]>([]);
  const [paymentsTable, setPaymentsTable] = useState<PaymentRow[]>([]);
  const [customSections, setCustomSections] = useState<CustomSection[]>([]);

  // Signing options
  const [includeSigning, setIncludeSigning] = useState(true);
  const [signerName, setSignerName] = useState('');
  const [signerDesignation, setSignerDesignation] = useState('Co-Founder');
  const [signerSignatureData, setSignerSignatureData] = useState('');
  const [clientSignatureData, setClientSignatureData] = useState('');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      api<IntakeItem[] | { intakes: IntakeItem[] }>('/api/intakes?limit=100').catch(() => []),
      api<ProposalTemplateSettingsData>('/api/proposal-settings').catch(() => null),
    ])
      .then(([intakeData, settingsData]) => {
        const rawIntakes = Array.isArray(intakeData) ? intakeData : (intakeData?.intakes || []);
        setIntakes(rawIntakes);
        if (settingsData) {
          setOurCompanyName(settingsData.ourCompanyName || 'Cosmiq OS');
          setOurCompanyDetails(settingsData.ourCompanyDetails || '');
          setSignerName(settingsData.signerName || '');
          setSignerDesignation(settingsData.signerDesignation || 'Co-Founder');
          setSignerSignatureData(settingsData.signerSignatureData || '');
          setDataPrivacy(settingsData.defaultDataPrivacy || '');
        }
      })
      .finally(() => setLoading(false));
  }, []);

  function handleSelectIntake(intakeIdStr: string) {
    setSelectedIntakeId(intakeIdStr);
    const found = intakes.find((i) => String(i.id) === intakeIdStr);
    if (!found) return;

    const detectedEmail = detectEmailFromLead(found);
    setClientCompany(found.company_name || 'Client Company');
    setClientName(found.contact_person || found.company_name || '');
    setClientEmail(detectedEmail);
    setClientPhone(found.external_user_id || '');
    setChannel(found.channel || 'direct');
  }

  async function generateWithAi() {
    if (!aiBrief.trim()) {
      setAiError('Describe the project before generating a proposal.');
      return;
    }
    setAiBusy(true);
    setAiError('');
    try {
      const selectedIntake = intakes.find((i) => String(i.id) === selectedIntakeId);
      const draft = await api<ProposalDraftResponse>('/api/contract-proposals/generate', {
        method: 'POST',
        body: JSON.stringify({
          brief: aiBrief.trim(),
          clientCompany: clientCompany.trim() || undefined,
          clientName: clientName.trim() || undefined,
          serviceName: selectedIntake?.service_name || undefined,
          channel: channel || undefined,
        }),
      });

      setScopeOfProject(draft.scopeOfProject || '');
      setPhasesAndTimeline(draft.phasesAndTimeline || '');
      setPaymentSchedules(draft.paymentSchedules || '');
      setSuccessMetrics(draft.successMetrics || '');
      setOngoingCost(draft.ongoingCost || '');
      setSupportAndWarranty(draft.supportAndWarranty || '');
      setDataPrivacy(draft.dataPrivacy || '');
      setPhasesTable(Array.isArray(draft.phasesTable) ? draft.phasesTable : []);
      setPaymentsTable(Array.isArray(draft.paymentsTable) ? draft.paymentsTable : []);
      setCustomSections(Array.isArray(draft.customSections) ? draft.customSections : []);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Could not generate the proposal draft.');
    } finally {
      setAiBusy(false);
    }
  }

  async function submitProposal(andDownloadPdf: boolean) {
    if (!clientCompany.trim()) {
      setError("Please select a lead or enter the customer's company name.");
      return;
    }

    setBusy(true);
    setError('');
    try {
      const selectedIntake = intakes.find((i) => String(i.id) === selectedIntakeId);
      const created = await api<{ id: number; proposal_number: string }>('/api/contract-proposals', {
        method: 'POST',
        body: JSON.stringify({
          intakeId: selectedIntake?.id ?? null,
          sessionId: selectedIntake?.session_id ?? null,
          channel: channel || 'direct',
          ourCompanyName: ourCompanyName.trim() || 'Cosmiq OS',
          ourCompanyDetails,
          clientCompany: clientCompany.trim(),
          clientName: clientName.trim(),
          clientEmail: clientEmail.trim(),
          clientPhone: clientPhone.trim(),
          clientDesignation: clientDesignation.trim() || 'Director',
          proposalDate,
          scopeOfProject,
          phasesAndTimeline,
          paymentSchedules,
          successMetrics,
          ongoingCost,
          supportAndWarranty,
          dataPrivacy,
          customSections: customSections
            .map((section) => ({ heading: section.heading.trim(), content: section.content.trim() }))
            .filter((section) => section.heading !== '' || section.content !== ''),
          phasesTable: phasesTable.filter(rowHasContent),
          paymentsTable: paymentsTable.filter(rowHasContent),
          includeSigning,
          signerName: signerName.trim(),
          signerDesignation: signerDesignation.trim() || 'Co-Founder',
          signerSignatureData,
          clientSignatureData,
          status,
        }),
      });

      if (andDownloadPdf && created.id) {
        const a = document.createElement('a');
        a.href = `/api/contract-proposals/${created.id}/pdf?download=1`;
        a.download = `${created.proposal_number || 'proposal'}.pdf`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }

      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save proposal.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card xl" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-head-title">
            <strong>New Business Proposal</strong>
            <span className="pill">CONTRACT PDF BUILDER</span>
          </div>
          <button type="button" className="banner-close" onClick={onClose} aria-label="Close new proposal modal">
            ✕
          </button>
        </div>

        {error && <div className="banner error">{error}</div>}

        {loading ? (
          <div className="muted small" style={{ padding: 32, textAlign: 'center' }}>
            Loading leads &amp; proposal defaults…
          </div>
        ) : (
          <div className="form">
            {/* Section A: Our Company & Customer's Company (Acquired from Lead) */}
            <div className="modal-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="stat-label">Parties · Our Company &amp; Customer Company</span>
                <div className="toolbar">
                  <button
                    type="button"
                    className={`btn btn-sm ${leadMode === 'existing' ? 'primary' : 'secondary'}`}
                    onClick={() => setLeadMode('existing')}
                  >
                    Acquire From Lead
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${leadMode === 'custom' ? 'primary' : 'secondary'}`}
                    onClick={() => {
                      setLeadMode('custom');
                      setSelectedIntakeId('');
                    }}
                  >
                    Custom / Manual
                  </button>
                </div>
              </div>

              {leadMode === 'existing' && (
                <div>
                  <label>
                    Select Inbound Lead
                    <select value={selectedIntakeId} onChange={(e) => handleSelectIntake(e.target.value)}>
                      <option value="">-- Choose a Lead from Website / WhatsApp --</option>
                      {intakes.map((intake) => (
                        <option key={intake.id} value={String(intake.id)}>
                          [{intake.channel === 'website' ? 'WEBSITE' : intake.channel.toUpperCase()}] {intake.company_name || 'Prospect'} — {intake.service_name || 'Inquiry'} ({intake.external_user_id})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}

              <div className="grid-2">
                {/* Left: Our Company (Auto-filled) */}
                <div className="modal-subpanel">
                  <span className="stat-label">From · Our Company (Auto-filled)</span>
                  <label>
                    Our Company Name
                    <input
                      type="text"
                      value={ourCompanyName}
                      onChange={(e) => setOurCompanyName(e.target.value)}
                    />
                  </label>
                  <label>
                    Our Company Details
                    <textarea
                      rows={2}
                      value={ourCompanyDetails}
                      onChange={(e) => setOurCompanyDetails(e.target.value)}
                      style={{ minHeight: 64 }}
                    />
                  </label>
                  <div className="grid-2">
                    <label>
                      Date
                      <input
                        type="date"
                        value={proposalDate}
                        onChange={(e) => setProposalDate(e.target.value)}
                      />
                    </label>
                    <label>
                      Initial Status
                      <select
                        value={status}
                        onChange={(e) => setStatus(e.target.value as 'pending' | 'sent' | 'accepted' | 'rejected')}
                      >
                        <option value="pending">Pending</option>
                        <option value="sent">Sent</option>
                        <option value="accepted">Accepted</option>
                        <option value="rejected">Rejected</option>
                      </select>
                    </label>
                  </div>
                </div>

                {/* Right: Customer Company (Acquired from Lead) */}
                <div className="modal-subpanel">
                  <span className="stat-label">To · Customer Company (From Lead)</span>
                  <label>
                    Customer Company Name *
                    <input
                      type="text"
                      required
                      value={clientCompany}
                      onChange={(e) => setClientCompany(e.target.value)}
                      placeholder="e.g. FQLab and Research Centre Pvt Ltd"
                    />
                  </label>
                  <div className="grid-2">
                    <label>
                      Lead / Contact Name
                      <input
                        type="text"
                        value={clientName}
                        onChange={(e) => setClientName(e.target.value)}
                        placeholder="Authorized contact name"
                      />
                    </label>
                    <label>
                      Work Email
                      <input
                        type="email"
                        value={clientEmail}
                        onChange={(e) => setClientEmail(e.target.value)}
                        placeholder="contact@company.com"
                      />
                    </label>
                  </div>
                  <div className="grid-2">
                    <label>
                      Phone / User ID
                      <input
                        type="text"
                        value={clientPhone}
                        onChange={(e) => setClientPhone(e.target.value)}
                        placeholder="+91..."
                      />
                    </label>
                    <label>
                      Customer Designation
                      <input
                        type="text"
                        value={clientDesignation}
                        onChange={(e) => setClientDesignation(e.target.value)}
                        placeholder="Director"
                      />
                    </label>
                  </div>
                </div>
              </div>
            </div>

            {/* AI drafting panel: describe the project and fill the sections */}
            <div className="modal-section ai-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="stat-label">Chat with AI · Describe the project</span>
                <span className="pill">AI DRAFTER</span>
              </div>
              <textarea
                rows={4}
                value={aiBrief}
                onChange={(e) => setAiBrief(e.target.value)}
                placeholder="Tell the AI what this proposal is about, what it should include, and any extras such as extra phases, payment milestones, team details, or assumptions…"
              />
              {aiError && <div className="banner error">{aiError}</div>}
              <div className="toolbar" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="muted small">
                  The AI fills the sections below using the selected lead. Review and edit before saving.
                </span>
                <button
                  type="button"
                  className="btn primary"
                  disabled={aiBusy || !aiBrief.trim()}
                  onClick={generateWithAi}
                >
                  {aiBusy ? 'Generating…' : 'Generate with AI'}
                </button>
              </div>
            </div>

            {/* Section B: Optional Proposal Content Sections */}
            <div className="modal-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="stat-label">Proposal Sections (All Optional — Empty Sections Omitted From PDF)</span>
              </div>

              <label>
                1. Scope of Project (Optional)
                <textarea
                  rows={3}
                  value={scopeOfProject}
                  onChange={(e) => setScopeOfProject(e.target.value)}
                  placeholder="Describe the project objectives, systems covered, and core deliverables…"
                />
              </label>

              <label>
                2. Phases and Timeline (Optional)
                <textarea
                  rows={3}
                  value={phasesAndTimeline}
                  onChange={(e) => setPhasesAndTimeline(e.target.value)}
                  placeholder="Outline delivery phases, pilot duration, milestones, and expected ship dates…"
                />
              </label>
              <TableEditor<PhaseRow>
                label="Phases table (shown in the PDF when rows are added)"
                columns={[
                  { key: 'phase', label: 'Phase' },
                  { key: 'activities', label: 'Activities' },
                  { key: 'timeline', label: 'Timeline' },
                ]}
                rows={phasesTable}
                blankRow={{ phase: '', activities: '', timeline: '' }}
                onChange={setPhasesTable}
              />

              <div className="grid-2">
                <div className="proposal-field">
                  <label>
                    3. Payment Schedules (Optional)
                    <textarea
                      rows={3}
                      value={paymentSchedules}
                      onChange={(e) => setPaymentSchedules(e.target.value)}
                      placeholder="Specify milestone amounts, triggers, and billing schedule…"
                    />
                  </label>
                  <TableEditor<PaymentRow>
                    label="Payments table (shown in the PDF when rows are added)"
                    columns={[
                      { key: 'milestone', label: 'Milestone' },
                      { key: 'trigger', label: 'Trigger' },
                      { key: 'amount', label: 'Amount' },
                      { key: 'due', label: 'Due' },
                    ]}
                    rows={paymentsTable}
                    blankRow={{ milestone: '', trigger: '', amount: '', due: '' }}
                    onChange={setPaymentsTable}
                  />
                </div>

                <label>
                  4. Success Metrics (Optional)
                  <textarea
                    rows={3}
                    value={successMetrics}
                    onChange={(e) => setSuccessMetrics(e.target.value)}
                    placeholder="Define acceptance & success criteria (e.g. verified workflows, response SLAs)…"
                  />
                </label>
              </div>

              <div className="grid-2">
                <label>
                  5. Ongoing Cost (Optional)
                  <textarea
                    rows={3}
                    value={ongoingCost}
                    onChange={(e) => setOngoingCost(e.target.value)}
                    placeholder="Optional post-launch retainer, hosting, API usage, or recurring operational fees…"
                  />
                </label>

                <label>
                  6. Support and Warranty (Optional)
                  <textarea
                    rows={3}
                    value={supportAndWarranty}
                    onChange={(e) => setSupportAndWarranty(e.target.value)}
                    placeholder="Support hours, maintenance terms, bug-fix coverage, and response guarantees…"
                  />
                </label>
              </div>

              <label>
                7. Data Privacy (Optional — Auto-filled from Proposal Settings)
                <textarea
                  rows={4}
                  value={dataPrivacy}
                  onChange={(e) => setDataPrivacy(e.target.value)}
                  placeholder="Data protection, IP ownership, and confidentiality provisions…"
                />
              </label>
            </div>

            {/* Section B2: Custom sections (manual + AI-proposed) */}
            <div className="modal-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="stat-label">Custom Sections (Optional — Add Your Own Headings)</span>
                <button
                  type="button"
                  className="btn btn-sm secondary"
                  onClick={() => setCustomSections([...customSections, { heading: '', content: '' }])}
                >
                  + Add Custom Section
                </button>
              </div>

              {customSections.length === 0 ? (
                <span className="muted small">
                  Add extra sections such as Team, Assumptions, or Deliverables. The AI can also propose them.
                </span>
              ) : (
                customSections.map((section, index) => (
                  <div className="modal-subpanel" key={index}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span className="stat-label">Custom Section {index + 1}</span>
                      <button
                        type="button"
                        className="banner-close"
                        aria-label={`Remove custom section ${index + 1}`}
                        onClick={() => setCustomSections(customSections.filter((_, i) => i !== index))}
                      >
                        ✕
                      </button>
                    </div>
                    <label>
                      Custom Heading
                      <input
                        type="text"
                        value={section.heading}
                        onChange={(e) => {
                          const next = customSections.slice();
                          next[index] = { ...next[index], heading: e.target.value };
                          setCustomSections(next);
                        }}
                        placeholder="e.g. Team & Credentials"
                      />
                    </label>
                    <label>
                      Custom Content
                      <textarea
                        rows={3}
                        value={section.content}
                        onChange={(e) => {
                          const next = customSections.slice();
                          next[index] = { ...next[index], content: e.target.value };
                          setCustomSections(next);
                        }}
                        placeholder="Write the content for this section…"
                      />
                    </label>
                  </div>
                ))
              )}
            </div>

            {/* Section C: Signing Section */}
            <div className="modal-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="stat-label">8. Signing Section (Optional in Contract PDF)</span>
                <label className="notif-check-item">
                  <input
                    type="checkbox"
                    checked={includeSigning}
                    onChange={(e) => setIncludeSigning(e.target.checked)}
                  />
                  <span>Include Acceptance &amp; Signatures block in Contract PDF</span>
                </label>
              </div>

              {includeSigning && (
                <div className="grid-2">
                  <div className="modal-subpanel">
                    <span className="stat-label">Client Signatory ({clientCompany || 'Customer'})</span>
                    <label>
                      Lead Signer Name
                      <input
                        type="text"
                        value={clientName}
                        onChange={(e) => setClientName(e.target.value)}
                        placeholder="Lead / Authorized signer name"
                      />
                    </label>
                    <label>
                      Lead Signer Designation
                      <input
                        type="text"
                        value={clientDesignation}
                        onChange={(e) => setClientDesignation(e.target.value)}
                        placeholder="Director"
                      />
                    </label>
                    <SignaturePad
                      value={clientSignatureData}
                      onChange={setClientSignatureData}
                      label="Client Signature (Optional in PDF)"
                    />
                  </div>

                  <div className="modal-subpanel">
                    <span className="stat-label">Our Signatory ({ourCompanyName || 'CosmIQ OS'})</span>
                    <label>
                      Our Signer Name
                      <input
                        type="text"
                        value={signerName}
                        onChange={(e) => setSignerName(e.target.value)}
                        placeholder="Co-Founder / Representative"
                      />
                    </label>
                    <label>
                      Our Signer Designation
                      <input
                        type="text"
                        value={signerDesignation}
                        onChange={(e) => setSignerDesignation(e.target.value)}
                        placeholder="Co-Founder"
                      />
                    </label>
                    <SignaturePad
                      value={signerSignatureData}
                      onChange={setSignerSignatureData}
                      label="Our Signature (Auto-filled from Settings)"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Footer Actions */}
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn secondary" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button
                type="button"
                className="btn secondary"
                disabled={busy}
                onClick={() => submitProposal(false)}
              >
                {busy ? 'Saving…' : 'Save Proposal'}
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => submitProposal(true)}
              >
                <span>{busy ? 'Generating…' : 'Save & Download PDF'}</span>
                <span>↓</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
