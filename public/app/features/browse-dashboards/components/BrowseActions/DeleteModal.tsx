import { css } from '@emotion/css';
import { skipToken } from '@reduxjs/toolkit/query';
import { useState } from 'react';

import { type GrafanaTheme2 } from '@grafana/data';
import { Trans, t } from '@grafana/i18n';
import { reportInteraction } from '@grafana/runtime';
import { Alert, Button, ConfirmModal, ScrollContainer, Stack, Text, useStyles2 } from '@grafana/ui';

import { type DeletionPreviewItem, useGetFolderDeletionPreviewQuery } from '../../api/folderDeletionPreview';
import { type DashboardTreeSelection } from '../../types';
import { getSelectedUIDs } from '../../utils/dashboards';
import { DeletedDashboardsInfo } from '../DeletedDashboardsInfo';

export interface Props {
  isOpen: boolean;
  onConfirm: () => Promise<void>;
  onDismiss: () => void;
  selectedItems: DashboardTreeSelection;
}

export const DeleteModal = ({ isOpen, onConfirm, onDismiss, selectedItems }: Props) => {
  const [isDeleting, setIsDeleting] = useState(false);
  const styles = useStyles2(getStyles);

  const folderUIDs = getSelectedUIDs(selectedItems, 'folder');
  const dashboardUIDs = getSelectedUIDs(selectedItems, 'dashboard');
  const showPreview = isOpen && folderUIDs.length > 0;
  const {
    currentData: preview,
    isFetching,
    isError,
    refetch,
  } = useGetFolderDeletionPreviewQuery(showPreview ? { folderUIDs, dashboardUIDs } : skipToken, {
    refetchOnMountOrArgChange: true,
  });
  const previewFailed = isError && !isFetching;
  const deletionDisabled = isDeleting || (showPreview && (isFetching || (!preview && !previewFailed)));

  const onDelete = async () => {
    if (deletionDisabled) {
      return;
    }
    reportInteraction('grafana_manage_dashboards_delete_clicked', {
      item_counts: {
        dashboard: Object.keys(selectedItems.dashboard).length,
        folder: Object.keys(selectedItems.folder).length,
      },
      source: 'browse_dashboards',
    });
    setIsDeleting(true);
    try {
      await onConfirm();
      setIsDeleting(false);
      onDismiss();
    } catch {
      setIsDeleting(false);
    }
  };

  return (
    <ConfirmModal
      body={
        <Stack direction="column" gap={2}>
          <DeletedDashboardsInfo target="folder" />
          {showPreview && (
            <>
              <Alert
                className={styles.warning}
                severity="warning"
                bottomSpacing={0}
                title={
                  previewFailed
                    ? t(
                        'browse-dashboards.delete-preview.warning-without-preview',
                        'Deleting the selected folders will also delete their contents.'
                      )
                    : t('browse-dashboards.delete-preview.warning', 'The resources listed below will be deleted.')
                }
              />
              <section
                className={styles.preview}
                aria-label={t('browse-dashboards.delete-preview.resource-list', 'Affected resources')}
              >
                <ScrollContainer height="100%" overflowX="hidden" showScrollIndicators>
                  <div className={styles.contents}>
                    {isFetching && (
                      <div role="status">
                        <Trans i18nKey="browse-dashboards.delete-preview.loading">Loading resources to delete…</Trans>
                      </div>
                    )}
                    {previewFailed && (
                      <Alert
                        severity="warning"
                        title={t(
                          'browse-dashboards.delete-preview.error',
                          'Could not load the complete list of resources to delete'
                        )}
                      >
                        <Button type="button" variant="secondary" size="sm" onClick={() => refetch()}>
                          <Trans i18nKey="browse-dashboards.delete-preview.retry">Retry</Trans>
                        </Button>
                      </Alert>
                    )}
                    {preview && !isFetching && !isError && <DeletionPreviewTree items={preview} />}
                  </div>
                </ScrollContainer>
              </section>
            </>
          )}
        </Stack>
      }
      confirmationText={t('browse-dashboards.action.confirmation-text', 'Delete')}
      confirmText={
        isDeleting
          ? t('browse-dashboards.action.deleting', 'Deleting...')
          : t('browse-dashboards.action.delete-button', 'Delete')
      }
      onDismiss={onDismiss}
      onConfirm={onDelete}
      title={t('browse-dashboards.action.delete-modal-title', 'Delete')}
      isOpen={isOpen}
      disabled={deletionDisabled}
    />
  );
};

function DeletionPreviewTree({ items }: { items: DeletionPreviewItem[] }) {
  const styles = useStyles2(getStyles);
  const labels: Record<DeletionPreviewItem['type'], string> = {
    folders: t('browse-dashboards.delete-preview.type-folder', 'Folder'),
    dashboards: t('browse-dashboards.delete-preview.type-dashboard', 'Dashboard'),
    alertrules: t('browse-dashboards.delete-preview.type-alert-rule', 'Alert rule'),
    recordingrules: t('browse-dashboards.delete-preview.type-recording-rule', 'Recording rule'),
    librarypanels: t('browse-dashboards.delete-preview.type-library-panel', 'Library panel'),
    variables: t('browse-dashboards.delete-preview.type-variable', 'Variable'),
  };

  function renderItems(nodes: DeletionPreviewItem[]) {
    return (
      <ul className={styles.list}>
        {nodes.map(({ uid, title, type, children }) => (
          <li key={`${type}/${uid}`}>
            {title}{' '}
            <Text color="secondary">
              {t('browse-dashboards.delete-preview.item-type', '({{type}})', { type: labels[type] })}
            </Text>
            {children && children.length > 0 && renderItems(children)}
          </li>
        ))}
      </ul>
    );
  }

  return renderItems(items);
}

const getStyles = (theme: GrafanaTheme2) => ({
  warning: css({
    fontSize: theme.typography.body.fontSize,
  }),
  preview: css({
    height: 'min(21rem, 35vh)',
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    overflow: 'hidden',
  }),
  contents: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1),
    overflowWrap: 'anywhere',
    padding: theme.spacing(1.5, 2),
    fontSize: theme.typography.body.fontSize,
  }),
  list: css({
    marginBlock: 0,
    paddingInlineStart: theme.spacing(3),
  }),
});
