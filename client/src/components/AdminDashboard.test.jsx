import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminDashboard from './AdminDashboard.jsx';

vi.mock('./LocationMap.jsx', () => ({ LocationMap: () => null }));

const initialReport = {
  id: 26,
  report_code: 'SCC-2026-000026',
  type: 'Water & drainage',
  ward: 'Ward 1',
  description: 'A water pipe is leaking near the main road.',
  status: 'submitted',
  priority: 'normal',
  assigned_department: null,
  assigned_to: null,
  public_response: null,
  internal_notes: null,
  due_at: null,
  citizen_name: 'Ayesha Rahman',
  citizen_email: 'ayesha@example.com',
  photos: [],
  history: [],
};

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockAdminApi() {
  let report = { ...initialReport };
  let createdReport;
  let staffMembers = [
    { id: 9, name: 'SCC Officer', email: 'officer@scc.local', role: 'scc_officer', department: 'Roads' },
    { id: 4, name: 'SCC Super Admin', email: 'admin@scc.local', role: 'super_admin', department: null },
  ];
  globalThis.fetch = vi.fn(async (path, options = {}) => {
    const url = String(path);
    if (url === '/api/assistant/chat') {
      return jsonResponse({ reply: 'The live SCC database currently shows 1 report.' });
    }
    if (url === '/api/admin/overview') {
      return jsonResponse({ total: 1, newToday: 1, newReports: 1, inProgress: 0, resolved: 0, overdue: 0, byCategory: [], dailyTrend: [], byWard: [] });
    }
    if (url.startsWith('/api/admin/reports?')) return jsonResponse({ items: report ? [report] : [], total: report ? 1 : 0 });
    if (url === '/api/admin/audit-log?limit=12' || url === '/api/admin/duplicate-candidates') return jsonResponse([]);
    if (url === '/api/admin/staff' && options.method !== 'POST') return jsonResponse(staffMembers);
    if (url === '/api/admin/staff' && options.method === 'POST') {
      const newMember = { id: 10, ...JSON.parse(options.body) };
      staffMembers = [...staffMembers, newMember];
      return jsonResponse(newMember);
    }
    if (url === '/api/admin/staff/9/reset-password' && options.method === 'POST') return jsonResponse({ message: 'Staff password reset.' });
    if (url.startsWith('/api/admin/staff/') && options.method === 'PATCH') {
      const staffId = Number(url.split('/').pop());
      const updates = JSON.parse(options.body);
      staffMembers = staffMembers.map((member) => member.id === staffId ? { ...member, ...updates } : member);
      return jsonResponse(staffMembers.find((member) => member.id === staffId));
    }
    if (url.startsWith('/api/admin/staff/') && options.method === 'DELETE') {
      const staffId = Number(url.split('/').pop());
      staffMembers = staffMembers.filter((member) => member.id !== staffId);
      return jsonResponse({ message: 'Staff account deactivated.' });
    }
    if (url === '/api/admin/citizens') return jsonResponse([{ id: 3, name: 'Ayesha Rahman', email: 'ayesha@example.com' }]);
    if (url === '/api/admin/reports' && options.method === 'POST') {
      createdReport = JSON.parse(options.body);
      return jsonResponse({ id: 31, report_code: 'SCC-2026-000031', status: 'submitted' });
    }
    if (url === `/api/admin/reports/${report.id}` && options.method === 'PATCH') {
      report = { ...report, ...JSON.parse(options.body) };
      return jsonResponse(report);
    }
    if (url === `/api/admin/reports/${report.id}` && options.method === 'DELETE') {
      report = null;
      return jsonResponse({ message: 'Report archived.' });
    }
    if (url === `/api/admin/reports/${report.id}`) return jsonResponse(report);
    return jsonResponse({ message: `Unexpected request: ${url}` });
  });
  return () => ({ report, createdReport });
}

async function openReport(user) {
  await screen.findByText(initialReport.report_code);
  await user.click(screen.getByText(initialReport.report_code));
  return screen.findByRole('dialog', { name: /Water & drainage/ });
}

describe('admin report management', () => {
  beforeEach(() => {
    vi.stubGlobal('EventSource', class {
      close() {}
    });
    mockAdminApi();
  });

  it('explains why report controls are unavailable to the read-only demo account', async () => {
    const user = userEvent.setup();
    const onLogout = vi.fn();
    render(<AdminDashboard user={{ name: 'Demo Viewer', role: 'viewer' }} onLogout={onLogout} />);
    await openReport(user);

    expect(screen.getByText('Read-only demo account').closest('.admin-readonly-notice')).toHaveTextContent('sign in with the SCC staff email and password configured in Render');
    expect(screen.getByRole('button', { name: /Sign out to switch account/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Accept \/ acknowledge report/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Public response')).toBeDisabled();
    expect(screen.getByLabelText('Estimated due date')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Sign out and switch to SCC staff' }));
    expect(onLogout).toHaveBeenCalledOnce();
  });

  it('allows staff to enter and save public responses and due dates', async () => {
    const getReport = mockAdminApi();
    const user = userEvent.setup();
    render(<AdminDashboard user={{ name: 'SCC Officer', role: 'scc_officer' }} onLogout={vi.fn()} />);
    await openReport(user);

    const responseInput = screen.getByLabelText('Public response');
    const dueDateInput = screen.getByLabelText('Estimated due date');
    await user.type(responseInput, 'Our water team has been assigned to repair the leak.');
    await user.type(dueDateInput, '2026-11-02');
    expect(responseInput).toHaveValue('Our water team has been assigned to repair the leak.');
    expect(dueDateInput).toHaveValue('2026-11-02');

    await user.click(screen.getByRole('button', { name: 'Save report updates' }));
    await waitFor(() => expect(getReport().report.public_response).toBe('Our water team has been assigned to repair the leak.'));
    expect(getReport().report.dueAt).toBe('2026-11-02');
    expect(await screen.findByRole('status')).toHaveTextContent('Report updates saved.');
    expect(screen.getByLabelText('Public response')).toHaveValue('Our water team has been assigned to repair the leak.');
  });

  it('provides an explicit accept action and moves submitted reports to acknowledged', async () => {
    const getReport = mockAdminApi();
    const user = userEvent.setup();
    render(<AdminDashboard user={{ name: 'SCC Officer', role: 'scc_officer' }} onLogout={vi.fn()} />);
    await openReport(user);

    await user.click(screen.getByRole('button', { name: 'Accept / acknowledge report' }));

    await waitFor(() => expect(getReport().report.status).toBe('acknowledged'));
    expect(await screen.findByRole('status')).toHaveTextContent('SCC-2026-000026 accepted and acknowledged.');
    expect(screen.getByLabelText('Status')).toHaveValue('acknowledged');
    expect(screen.queryByRole('button', { name: 'Accept / acknowledge report' })).not.toBeInTheDocument();
  });

  it('lets authorized staff create a report for an active citizen', async () => {
    const getApiState = mockAdminApi();
    const user = userEvent.setup();
    render(<AdminDashboard user={{ name: 'SCC Officer', role: 'scc_officer' }} onLogout={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Create report' }));

    await user.selectOptions(screen.getByLabelText('Citizen'), '3');
    await user.selectOptions(screen.getByLabelText('Category'), 'Roads');
    await user.selectOptions(screen.getByLabelText('Ward'), 'Ward 2');
    await user.type(screen.getByLabelText('Description'), 'A pothole needs repair by the school.');
    await user.click(screen.getAllByRole('button', { name: 'Create report', exact: true })[1]);

    await waitFor(() => expect(getApiState().createdReport).toMatchObject({
      user_id: 3,
      type: 'Roads',
      ward: 'Ward 2',
      description: 'A pothole needs repair by the school.',
    }));
    expect(await screen.findByRole('status')).toHaveTextContent('Report created.');
  });

  it('lets SCC staff ask Civic Pulse AI about live organization-wide reports', async () => {
    const user = userEvent.setup();
    render(<AdminDashboard user={{ name: 'SCC Officer', role: 'scc_officer' }} onLogout={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: 'Ask Civic Pulse AI' }));
    expect(screen.getByText(/current SCC report totals, statuses, categories, and wards/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Ask Civic Pulse AI'), 'How many reports are in the database?');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('The live SCC database currently shows 1 report.')).toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/assistant/chat', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ message: 'How many reports are in the database?' }),
    }));
  });

  it('allows the super admin to archive a report from its detail view', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<AdminDashboard user={{ name: 'SCC Admin', role: 'super_admin' }} onLogout={vi.fn()} />);
    await openReport(user);
    await user.click(screen.getByRole('button', { name: 'Archive report' }));

    expect(await screen.findByRole('status')).toHaveTextContent(`${initialReport.report_code} archived.`);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/admin/reports/${initialReport.id}`, expect.objectContaining({
      method: 'DELETE',
    }));
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockRestore();
  });

  it('manages staff inline and protects the super-admin role from deactivation', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<AdminDashboard user={{ name: 'SCC Admin', role: 'super_admin' }} onLogout={vi.fn()} />);

    await screen.findByText('SCC Officer');
    const officerRow = screen.getByText('SCC Officer').closest('li');
    expect(within(officerRow).getByText('officer@scc.local · Roads')).toBeInTheDocument();
    const superAdminRow = screen.getByText('SCC Super Admin').closest('li');
    expect(within(superAdminRow).getByRole('combobox', { name: 'Role for SCC Super Admin' })).toBeDisabled();
    expect(within(superAdminRow).getByRole('button', { name: 'Deactivate' })).toBeDisabled();
    expect(within(officerRow).getByRole('button', { name: 'Deactivate' })).toHaveClass('button-danger');

    await user.selectOptions(screen.getByLabelText('Role for SCC Officer'), 'viewer');
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/admin/staff/9', expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ role: 'viewer' }),
    })));
    await user.selectOptions(screen.getByLabelText('Department for SCC Officer'), 'Water & drainage');
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/admin/staff/9', expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ department: 'Water & drainage' }),
    })));

    await user.click(screen.getAllByRole('button', { name: 'Reset password' })[0]);
    await user.type(screen.getByLabelText('New password for SCC Officer'), 'CivicPulse2026!');
    await user.click(screen.getByRole('button', { name: 'Save password' }));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/admin/staff/9/reset-password', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ password: 'CivicPulse2026!' }),
    })));

    await user.click(within(screen.getByText('SCC Officer').closest('li')).getByRole('button', { name: 'Deactivate' }));
    expect(confirm).toHaveBeenCalledOnce();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/admin/staff/9', expect.objectContaining({
      method: 'DELETE',
    })));
    await waitFor(() => expect(screen.queryByText('SCC Officer')).not.toBeInTheDocument());

    await user.type(screen.getByLabelText('Staff name'), 'New Field Officer');
    await user.type(screen.getByLabelText('Staff email'), 'field.officer@scc.local');
    await user.type(screen.getByLabelText('Temporary password'), 'TemporaryPass2026!');
    await user.selectOptions(screen.getByLabelText('New staff role'), 'viewer');
    await user.selectOptions(screen.getByLabelText('New staff department'), 'Water & drainage');
    await user.click(screen.getByRole('button', { name: 'Create staff account' }));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/admin/staff', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        name: 'New Field Officer',
        email: 'field.officer@scc.local',
        password: 'TemporaryPass2026!',
        role: 'viewer',
        department: 'Water & drainage',
      }),
    })));
    expect(await screen.findByText('field.officer@scc.local · Water & drainage')).toBeInTheDocument();
    confirm.mockRestore();
  });
});
