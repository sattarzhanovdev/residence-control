import React, { useCallback, useEffect, useState } from 'react';
import { api, HistoryItem } from '../api';
import { colors } from '../theme';
import { Empty, ErrorText, ListGroup, ListRow, Screen } from '../ui';

export default function HistoryScreen() {
  const [list, setList] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    try { setList(await api.history()); setError(null); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <Screen top={false} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} refreshing={refreshing}>
      <ErrorText>{error}</ErrorText>
      {list && !list.length ? <Empty icon="time-outline" title="Пока пусто" text="Здесь появятся ваши проходы и открытия дверей" /> : null}
      {list && list.length ? (
        <ListGroup>
          {list.map((h, i) => (
            <ListRow key={i} icon={h.ok ? 'checkmark-circle' : 'close-circle'} iconColor={h.ok ? colors.cerulean : colors.danger}
              title={h.text || (h.ok ? 'Открыто' : 'Не открылась')} subtitle={`${h.door}${h.source === 'app' ? ' · в приложении' : ''}`}
              value={new Date(h.at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} />
          ))}
        </ListGroup>
      ) : null}
    </Screen>
  );
}
