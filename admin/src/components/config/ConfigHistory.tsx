import { useEffect, useMemo, useState } from 'react';

import { createApiClient, type ConfigChannel, type ConfigDocument, type ConfigPlatform } from '../../lib/api-client';

interface ConfigHistoryProps {
  environment?: string;
  schemaVersion?: number;
  platform?: ConfigPlatform;
  channel?: ConfigChannel;
}

export default function ConfigHistory({
  environment = 'development',
  schemaVersion = 1,
  platform = 'android',
  channel = 'stable',
}: ConfigHistoryProps) {
  const api = useMemo(() => createApiClient(), []);
  const [items, setItems] = useState<ConfigDocument[]>([]);
  const [status, setStatus] = useState<string>('Loading config history...');
  const [busyId, setBusyId] = useState<string | null>(null);

  async function loadHistory() {
    try {
      const response = await api.getConfigHistory({
        environment,
        schemaVersion,
        platform,
        channel,
      });

      setItems(response.items);
      setStatus(response.items.length === 0 ? 'No config history found for this selector.' : '');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Unable to load config history.');
    }
  }

  useEffect(() => {
    void loadHistory();
  }, [environment, schemaVersion, platform, channel]);

  async function handleRollback(id: string) {
    if (!window.confirm('Reactivate this config version?')) {
      return;
    }

    setBusyId(id);

    try {
      await api.rollbackConfig(id);
      await loadHistory();
      setStatus('Rollback complete.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Rollback failed.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section style={{ display: 'grid', gap: '16px' }}>
      {status ? <p style={{ margin: 0 }}>{status}</p> : null}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th align="left">Config version</th>
              <th align="left">Status</th>
              <th align="left">Channel</th>
              <th align="left">Platform</th>
              <th align="left">Published</th>
              <th align="left">By</th>
              <th align="left">Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} style={{ borderTop: '1px solid rgba(20, 33, 61, 0.08)' }}>
                <td>{item.configVersion}</td>
                <td>{item.status}</td>
                <td>{item.channel}</td>
                <td>{item.platform}</td>
                <td>{item.publishedAt ?? 'Not published'}</td>
                <td>{item.publishedBy ?? 'Unknown'}</td>
                <td>
                  <a href={`/config/${item.id}`}>View</a>{' '}
                  <button type="button" onClick={() => void handleRollback(item.id)} disabled={busyId === item.id}>
                    Rollback
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}