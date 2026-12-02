import { render as rtlRender, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { TestProvider } from 'test/helpers/TestProvider';

import { setBackendSrv } from '@grafana/runtime';
import { setupMockServer } from '@grafana/test-utils/server';
import { folderHandlers, getFolderFixtures } from '@grafana/test-utils/unstable';
import { backendSrv } from 'app/core/services/backend_srv';
import { contextSrv } from 'app/core/services/context_srv';
import { AccessControlAction } from 'app/types/accessControl';

import { PAGE_SIZE } from '../../api/constants';

import { DeleteModal, type Props } from './DeleteModal';

function render(...[ui, options]: Parameters<typeof rtlRender>) {
  rtlRender(<TestProvider>{ui}</TestProvider>, options);
}

const [, { folderA }] = getFolderFixtures();

setBackendSrv(backendSrv);
const server = setupMockServer();

describe('browse-dashboards DeleteModal', () => {
  const mockOnDismiss = jest.fn();
  const mockOnConfirm = jest.fn();

  const defaultProps: Props = {
    isOpen: true,
    onConfirm: mockOnConfirm,
    onDismiss: mockOnDismiss,
    selectedItems: {
      $all: false,
      folder: {},
      dashboard: {},
      panel: {},
    },
  };

  beforeEach(() => {
    mockOnConfirm.mockClear();
    jest.spyOn(contextSrv, 'hasPermission').mockImplementation((action) => action === AccessControlAction.FoldersRead);
  });

  afterEach(() => jest.restoreAllMocks());

  it('renders a dialog with the correct title', async () => {
    render(<DeleteModal {...defaultProps} />);

    expect(await screen.findByRole('dialog', { name: 'Delete' })).toBeInTheDocument();
  });

  it('displays a `Delete` button', async () => {
    render(<DeleteModal {...defaultProps} />);

    expect(await screen.findByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });

  it('displays a `Cancel` button', async () => {
    render(<DeleteModal {...defaultProps} />);

    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('only enables the `Delete` button if the confirmation text is typed', async () => {
    render(<DeleteModal {...defaultProps} />);

    const confirmationInput = await screen.findByPlaceholderText('Type "Delete" to confirm');
    await userEvent.type(confirmationInput, 'Delete');

    expect(await screen.findByRole('button', { name: 'Delete' })).toBeEnabled();
  });

  it('calls onConfirm when clicking the `Delete` button', async () => {
    render(<DeleteModal {...defaultProps} />);

    const confirmationInput = await screen.findByPlaceholderText('Type "Delete" to confirm');
    await userEvent.type(confirmationInput, 'Delete');

    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(mockOnConfirm).toHaveBeenCalled();
  });

  it('calls onDismiss when clicking the `Cancel` button', async () => {
    render(<DeleteModal {...defaultProps} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(mockOnDismiss).toHaveBeenCalled();
  });

  it('calls onDismiss when clicking the X', async () => {
    render(<DeleteModal {...defaultProps} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(mockOnDismiss).toHaveBeenCalled();
  });

  it('shows resources under their folders and keeps separately selected dashboards at the top level', async () => {
    const root = folderA.item.uid;
    const child = 'child';
    const leaf = 'leaf';
    const hits = [
      { name: child, folder: root, resource: 'folders', title: 'Child folder' },
      { name: leaf, folder: child, resource: 'folders', title: 'Grandchild folder' },
      ...Array.from({ length: PAGE_SIZE }, (_, i) => ({
        name: `dashboard-${i}`,
        folder: leaf,
        resource: 'dashboards',
        title: `Dashboard ${i}`,
      })),
      { name: 'last-dashboard', folder: leaf, resource: 'dashboards', title: 'Last dashboard' },
    ];
    server.use(
      http.get<{ folderUid: string }>(folderHandlers.FOLDER_BY_NAME, ({ params: { folderUid } }) =>
        HttpResponse.json(
          folderHandlers.buildFolderResource({
            uid: folderUid,
            title: folderUid === child ? 'Child folder' : folderA.item.title,
          })
        )
      ),
      http.get('/apis/dashboard.grafana.app/:version/namespaces/:namespace/dashboards/standalone/dto', () =>
        HttpResponse.json({
          kind: 'DashboardWithAccessInfo',
          metadata: { name: 'standalone' },
          spec: { title: 'Standalone dashboard', elements: {} },
          access: {},
        })
      ),
      http.get(`${folderHandlers.FOLDER_BY_NAME}/counts`, ({ params }) =>
        HttpResponse.json({
          counts:
            params.folderUid === leaf
              ? [
                  { resource: 'dashboards', count: 51 },
                  { resource: 'alertrules', count: 1 },
                  { resource: 'recordingrules', count: 1 },
                  { resource: 'librarypanels', count: 1 },
                  { resource: 'variables', count: 1 },
                ]
              : [{ resource: 'folders', count: 1 }],
        })
      ),
      http.get('/apis/dashboard.grafana.app/v0alpha1/namespaces/:namespace/search', ({ request }) => {
        const params = new URL(request.url).searchParams;
        const offset = Number(params.get('offset') ?? 0);
        const matches = hits.filter(
          (hit) => hit.folder === params.get('folder') && hit.resource === `${params.get('type')}s`
        );
        return HttpResponse.json({ hits: matches.slice(offset, offset + PAGE_SIZE), totalHits: matches.length });
      }),
      http.get(`/api/ruler/grafana/api/v1/rules/${leaf}`, () =>
        HttpResponse.json({
          'Grandchild folder': [
            {
              rules: [
                { grafana_alert: { uid: 'alert', title: 'CPU alert' } },
                { grafana_alert: { uid: 'recording', title: 'Request rate', record: {} } },
              ],
            },
          ],
        })
      ),
      http.get('/api/library-elements', () =>
        HttpResponse.json({ result: { elements: [{ uid: 'panel', name: 'Capacity panel' }], totalCount: 1 } })
      ),
      http.get('/apis/dashboard.grafana.app/v2beta1/namespaces/:namespace/variables', ({ request }) =>
        HttpResponse.json({
          items:
            new URL(request.url).searchParams.get('labelSelector') === `grafana.app/folder=${leaf}`
              ? [{ metadata: { name: 'region--leaf' }, spec: { kind: 'CustomVariable', spec: { name: 'region' } } }]
              : [],
        })
      )
    );

    render(
      <DeleteModal
        {...defaultProps}
        selectedItems={{
          $all: false,
          folder: { [child]: true, [root]: true },
          dashboard: { 'last-dashboard': true, standalone: true },
          panel: {},
        }}
      />
    );

    expect(screen.getByRole('alert', { name: 'The resources listed below will be deleted.' })).toBeInTheDocument();
    const preview = within(screen.getByRole('region', { name: 'Affected resources' }));
    const standalone = (await preview.findByText('Standalone dashboard')).closest('li');
    const rootFolder = preview.getByText(folderA.item.title).closest('li');
    const childFolder = preview.getByText('Child folder').closest('li');
    const grandchild = preview.getByText('Grandchild folder').closest('li');
    expect(standalone).toHaveTextContent('Standalone dashboard (Dashboard)');
    expect(standalone?.parentElement).toBe(rootFolder?.parentElement);
    expect(childFolder?.parentElement?.closest('li')).toBe(rootFolder);
    expect(grandchild?.parentElement?.closest('li')).toBe(childFolder);

    const nestedResources = [
      ['Last dashboard', 'Dashboard'],
      ['CPU alert', 'Alert rule'],
      ['Request rate', 'Recording rule'],
      ['Capacity panel', 'Library panel'],
      ['region', 'Variable'],
    ];
    for (const [name, type] of nestedResources) {
      const item = preview.getByText(name).closest('li');
      expect(item).toHaveTextContent(`${name} (${type})`);
      expect(item?.parentElement?.closest('li')).toBe(grandchild);
    }
  });

  it('preserves the typed confirmation when retry loads the resource preview', async () => {
    let finishRetry = () => {};
    const retryCounts = new Promise<number>((resolve) => {
      finishRetry = () => resolve(0);
    });
    let retrying = false;
    server.use(
      http.get(`${folderHandlers.FOLDER_BY_NAME}/counts`, async () =>
        HttpResponse.json({ counts: [{ resource: 'folders', count: retrying ? await retryCounts : 3 }] })
      ),
      http.get('/apis/dashboard.grafana.app/v0alpha1/namespaces/:namespace/search', () =>
        HttpResponse.json({ hits: [], totalHits: 0 })
      )
    );
    render(
      <DeleteModal
        {...defaultProps}
        selectedItems={{ ...defaultProps.selectedItems, folder: { [folderA.item.uid]: true } }}
      />
    );

    expect(
      await screen.findByRole('alert', { name: 'Could not load the complete list of resources to delete' })
    ).toBeInTheDocument();

    const confirmationInput = screen.getByPlaceholderText('Type "Delete" to confirm');
    const deleteButton = screen.getByRole('button', { name: 'Delete' });
    await userEvent.type(confirmationInput, 'Delete');
    expect(deleteButton).toBeEnabled();

    retrying = true;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Loading resources to delete…');
    expect(deleteButton).toBeDisabled();

    finishRetry();
    const preview = within(screen.getByRole('region', { name: 'Affected resources' }));
    expect(await preview.findByRole('listitem')).toHaveTextContent(`${folderA.item.title} (Folder)`);

    expect(confirmationInput).toHaveValue('Delete');
    expect(deleteButton).toBeEnabled();
    await userEvent.click(deleteButton);
    expect(mockOnConfirm).toHaveBeenCalledTimes(1);
  });

  it('allows confirmation after loading the preview fails', async () => {
    server.use(folderHandlers.mockFolderCountsErrorHandler());
    render(
      <DeleteModal
        {...defaultProps}
        selectedItems={{ ...defaultProps.selectedItems, folder: { [folderA.item.uid]: true } }}
      />
    );

    const confirmationInput = screen.getByPlaceholderText('Type "Delete" to confirm');
    expect(confirmationInput).toBeDisabled();
    expect(
      await screen.findByRole('alert', { name: 'Deleting the selected folders will also delete their contents.' })
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();

    await userEvent.type(confirmationInput, 'Delete');
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(mockOnConfirm).toHaveBeenCalledTimes(1);
  });
});
