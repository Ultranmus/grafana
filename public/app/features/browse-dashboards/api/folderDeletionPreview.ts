import { handleRequestError } from '@grafana/api-clients';
import { dashboardAPIv2beta1 } from 'app/api/clients/dashboard/v2beta1';
import { folderAPIv1beta1 } from 'app/api/clients/folder/v1beta1';
import { getParsedCounts } from 'app/api/clients/folder/v1beta1/utils';
import { alertRuleApi } from 'app/features/alerting/unified/api/alertRuleApi';
import { GRAFANA_RULER_CONFIG } from 'app/features/alerting/unified/api/featureDiscoveryApi';
import { rulerRuleType } from 'app/features/alerting/unified/utils/rules';
import { AnnoKeyFolder } from 'app/features/apiserver/types';
import { getDashboardAPI } from 'app/features/dashboard/api/dashboard_api';
import { isDashboardV2Resource } from 'app/features/dashboard/api/utils';
import { getLibraryPanels } from 'app/features/library-panels/state/api';
import { getVariableSpecName } from 'app/features/variables-management/utils';
import { type useDispatch } from 'app/types/store';

import { browseDashboardsAPI } from './browseDashboardsAPI';
import { PAGE_SIZE } from './constants';
import { listDashboards, listFolders } from './services';

interface PreviewItem {
  uid: string;
  title: string;
  parentUID?: string;
}

const resourceTypes = ['folders', 'dashboards', 'alertrules', 'recordingrules', 'librarypanels', 'variables'] as const;
type ResourceType = (typeof resourceTypes)[number];

export interface DeletionPreviewItem {
  uid: string;
  title: string;
  type: ResourceType;
  children?: DeletionPreviewItem[];
}

const fresh = { subscribe: false, forceRefetch: true };
const titleCollator = new Intl.Collator();

function checkAborted(signal: AbortSignal) {
  if (signal.aborted) {
    throw new Error('Folder deletion preview was cancelled');
  }
}

async function listPages<T>(loadPage: (page: number) => Promise<T[]>, signal: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; ; page++) {
    checkAborted(signal);
    const next = await loadPage(page);
    items.push(...next);
    if (next.length < PAGE_SIZE) {
      return items;
    }
  }
}

async function listFolderVariables(dispatch: ReturnType<typeof useDispatch>, folderUID: string, signal: AbortSignal) {
  const items: PreviewItem[] = [];
  let token: string | undefined;
  do {
    checkAborted(signal);
    const page = await dispatch(
      dashboardAPIv2beta1.endpoints.listVariable.initiate(
        { labelSelector: `${AnnoKeyFolder}=${folderUID}`, limit: PAGE_SIZE, continue: token },
        fresh
      )
    ).unwrap();
    for (const variable of page.items) {
      if (variable.metadata.name) {
        items.push({ uid: variable.metadata.name, title: getVariableSpecName(variable) });
      }
    }
    token = page.metadata?.continue;
  } while (token);
  return items;
}

export const { useGetFolderDeletionPreviewQuery } = browseDashboardsAPI.injectEndpoints({
  endpoints: (build) => ({
    getFolderDeletionPreview: build.query<DeletionPreviewItem[], { folderUIDs: string[]; dashboardUIDs: string[] }>({
      keepUnusedDataFor: 0,
      async queryFn({ folderUIDs, dashboardUIDs }, { dispatch, signal }) {
        try {
          const resources = {
            folders: new Map<string, PreviewItem>(),
            dashboards: new Map<string, PreviewItem>(),
            alertrules: new Map<string, PreviewItem>(),
            recordingrules: new Map<string, PreviewItem>(),
            librarypanels: new Map<string, PreviewItem>(),
            variables: new Map<string, PreviewItem>(),
          } satisfies Record<ResourceType, Map<string, PreviewItem>>;
          const visited = new Set<string>();

          async function visitFolder(uid: string) {
            checkAborted(signal);
            if (visited.has(uid)) {
              return;
            }
            visited.add(uid);

            const { counts } = await dispatch(
              folderAPIv1beta1.endpoints.getFolderCounts.initiate({ name: uid }, fresh)
            ).unwrap();
            const expected = getParsedCounts(counts);
            const [folders, dashboards, rules, panels, variables] = await Promise.all([
              listPages((page) => listFolders(uid, undefined, page, PAGE_SIZE), signal),
              listPages((page) => listDashboards(uid, page, PAGE_SIZE), signal),
              expected.alertrules || expected.recordingrules
                ? dispatch(
                    alertRuleApi.endpoints.rulerNamespace.initiate(
                      { rulerConfig: GRAFANA_RULER_CONFIG, namespace: uid },
                      fresh
                    )
                  ).unwrap()
                : undefined,
              expected.librarypanels
                ? listPages(
                    async (page) =>
                      (await getLibraryPanels({ folderFilterUIDs: [uid], perPage: PAGE_SIZE, page, signal })).elements,
                    signal
                  )
                : [],
              expected.variables ? listFolderVariables(dispatch, uid, signal) : [],
            ]);

            const grafanaRules = Object.values(rules ?? {}).flatMap((groups) => groups.flatMap((group) => group.rules));
            const contents = {
              folders,
              dashboards,
              alertrules: grafanaRules
                .filter(rulerRuleType.grafana.alertingRule)
                .map(({ grafana_alert: rule }) => ({ uid: rule.uid, title: rule.title })),
              recordingrules: grafanaRules
                .filter(rulerRuleType.grafana.recordingRule)
                .map(({ grafana_alert: rule }) => ({ uid: rule.uid, title: rule.title })),
              librarypanels: panels.map((panel) => ({ uid: panel.uid, title: panel.name })),
              variables,
            } satisfies Record<ResourceType, PreviewItem[]>;

            for (const type of resourceTypes) {
              const uniqueItems = new Map(contents[type].map((item) => [item.uid, item]));
              // The list APIs can filter out resources the caller cannot read. Compare with folder counts
              // so an incomplete preview never looks like a complete one.
              if (uniqueItems.size !== (expected[type] ?? 0)) {
                throw new Error(
                  `Folder ${type} count mismatch: expected ${expected[type] ?? 0}, found ${uniqueItems.size}`
                );
              }
              for (const [itemUID, item] of uniqueItems) {
                resources[type].set(itemUID, { uid: itemUID, title: item.title, parentUID: uid });
              }
            }

            for (const child of folders) {
              await visitFolder(child.uid);
            }
          }

          for (const uid of folderUIDs) {
            if (!resources.folders.has(uid)) {
              const folder = await dispatch(
                folderAPIv1beta1.endpoints.getFolder.initiate({ name: uid }, fresh)
              ).unwrap();
              resources.folders.set(uid, { uid, title: folder.spec.title });
            }
            await visitFolder(uid);
          }

          const standaloneDashboards = dashboardUIDs.filter((uid) => !resources.dashboards.has(uid));
          if (standaloneDashboards.length > 0) {
            const api = await getDashboardAPI();
            for (const uid of standaloneDashboards) {
              checkAborted(signal);
              const dashboard = await api.getDashboardDTO(uid);
              const title = isDashboardV2Resource(dashboard) ? dashboard.spec.title : dashboard.dashboard.title;
              resources.dashboards.set(uid, { uid, title });
            }
          }

          const itemsByParent = new Map<string | undefined, DeletionPreviewItem[]>();
          for (const type of resourceTypes) {
            const items = [...resources[type].values()].sort((a, b) => titleCollator.compare(a.title, b.title));
            for (const { uid, title, parentUID } of items) {
              const siblings = itemsByParent.get(parentUID) ?? [];
              siblings.push({ uid, title, type });
              itemsByParent.set(parentUID, siblings);
            }
          }

          function buildTree(parentUID?: string): DeletionPreviewItem[] {
            const items = itemsByParent.get(parentUID) ?? [];
            itemsByParent.delete(parentUID);
            return items.map((item) => (item.type === 'folders' ? { ...item, children: buildTree(item.uid) } : item));
          }

          const data = buildTree();
          if (itemsByParent.size) {
            throw new Error('Folder contents changed while building the deletion preview');
          }
          return { data };
        } catch (error) {
          return handleRequestError(error);
        }
      },
    }),
  }),
});
