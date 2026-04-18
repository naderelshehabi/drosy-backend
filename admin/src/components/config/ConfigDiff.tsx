import { useEffect, useMemo, useState } from 'react';

import { createApiClient, type ConfigDocument } from '../../lib/api-client';

interface ConfigDiffProps {
  leftConfig?: unknown;
  rightConfig?: unknown;
  leftLabel?: string;
  rightLabel?: string;
  configId?: string;
}

function pretty(value: unknown) {
  return JSON.stringify(value ?? {}, null, 2).split('\n');
}

function DiffColumn({ label, lines, compare }: { label: string; lines: string[]; compare: string[] }) {
  return (
    <div style={{ minWidth: 0 }}>
      <h3>{label}</h3>
      <pre
        style={{
          margin: 0,
          padding: '16px',
          borderRadius: '14px',
          background: '#101828',
          color: '#f8fafc',
          overflowX: 'auto',
        }}
      >
        {lines.map((line, index) => {
          const changed = compare[index] !== line;
          return (
            <div key={`${label}-${index}`} style={{ background: changed ? 'rgba(250, 204, 21, 0.18)' : 'transparent' }}>
              {line}
            </div>
          );
        })}
      </pre>
    </div>
  );
}

export default function ConfigDiff({
  leftConfig,
  rightConfig,
  leftLabel = 'Current',
  rightLabel = 'Superseded',
  configId,
}: ConfigDiffProps) {
  const api = useMemo(() => createApiClient(), []);
  const [resolvedLeft, setResolvedLeft] = useState<unknown>(leftConfig);
  const [resolvedRight, setResolvedRight] = useState<unknown>(rightConfig);
  const [status, setStatus] = useState<string>(configId ? 'Loading config diff...' : '');

  useEffect(() => {
    if (!configId || leftConfig || rightConfig) {
      return;
    }

    let cancelled = false;

    const load = async () => {
      try {
        const current = await api.getConfig(configId);
        const currentDocument = current.document;

        if (cancelled) {
          return;
        }

        setResolvedLeft(currentDocument.payloadJson);

        if (!currentDocument.supersedesConfigVersion) {
          setResolvedRight({});
          setStatus('No superseded config is associated with this document yet.');
          return;
        }

        const history = await api.getConfigHistory({
          environment: currentDocument.environment,
          schemaVersion: currentDocument.schemaVersion,
          platform: currentDocument.platform,
          channel: currentDocument.channel,
          limit: 50,
        });
        const prior = history.items.find(
          (item: ConfigDocument) => item.configVersion === currentDocument.supersedesConfigVersion,
        );

        if (cancelled) {
          return;
        }

        setResolvedRight(prior?.payloadJson ?? {});
        setStatus('');
      } catch (error) {
        if (cancelled) {
          return;
        }

        setStatus(error instanceof Error ? error.message : 'Unable to load config diff.');
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [api, configId, leftConfig, rightConfig]);

  const leftLines = pretty(resolvedLeft);
  const rightLines = pretty(resolvedRight);

  return (
    <section style={{ display: 'grid', gap: '16px' }}>
      {status ? <p style={{ margin: 0 }}>{status}</p> : null}
      <div style={{ display: 'grid', gap: '16px', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
        <DiffColumn label={leftLabel} lines={leftLines} compare={rightLines} />
        <DiffColumn label={rightLabel} lines={rightLines} compare={leftLines} />
      </div>
    </section>
  );
}