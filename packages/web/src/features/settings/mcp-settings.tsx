import { useState, useEffect, useCallback } from 'react';
import { apiGet, apiPost, apiDelete } from '@shared/api/client';
import { useAuthStore } from '@shared/stores/auth-store';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { Label } from '@shared/ui/label';
import { Badge } from '@shared/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@shared/ui/select';
import { useToast } from '@shared/ui/toast';
import { KeyRound, Plus, Trash2, Copy, Check, Link2 } from 'lucide-react';

// ─── Types ───────────────────────────────────────────────────────────────────

interface McpToken {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface CreatedMcpToken extends McpToken {
  token: string;
}

const EXPIRY_OPTIONS = [
  { value: 'none', label: 'Без срока' },
  { value: '30', label: '30 дней' },
  { value: '90', label: '90 дней' },
  { value: '365', label: '365 дней' },
];

function formatDate(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for contexts without clipboard permission.
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      return true;
    } catch {
      return false;
    }
  }
}

// ─── Component ───────────────────────────────────────────────────────────────

export function McpSettings() {
  const [tokens, setTokens] = useState<McpToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState('none');
  const [creating, setCreating] = useState(false);
  const [createdToken, setCreatedToken] = useState<CreatedMcpToken | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const { addToast } = useToast();
  const workspaceId = useAuthStore((s) => s.workspace_id);

  const endpointUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/mcp` : '/mcp';

  // ─── Fetch tokens ────────────────────────────────────────────────────────

  const fetchTokens = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    try {
      const data = await apiGet<McpToken[]>('/mcp-tokens');
      setTokens(Array.isArray(data) ? data : []);
    } catch {
      setTokens([]);
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    fetchTokens();
  }, [fetchTokens]);

  // ─── Copy helpers ────────────────────────────────────────────────────────

  const handleCopy = async (id: string, text: string, label = 'Скопировано') => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
      addToast({ title: label, variant: 'success' });
    } else {
      addToast({ title: 'Не удалось скопировать', description: 'Выделите текст вручную', variant: 'danger' });
    }
  };

  // ─── Create ──────────────────────────────────────────────────────────────

  const handleCreate = async () => {
    if (!name.trim()) {
      addToast({ title: 'Введите название токена', variant: 'warning' });
      return;
    }
    setCreating(true);
    try {
      const created = await apiPost<CreatedMcpToken, { name: string; expiresInDays: number | null }>(
        '/mcp-tokens',
        {
          name: name.trim(),
          expiresInDays: expiry === 'none' ? null : Number(expiry),
        },
      );
      setCreatedToken(created);
      setName('');
      setExpiry('none');
      addToast({ title: 'Токен создан', description: 'Скопируйте его — он показан здесь один раз', variant: 'success' });
      fetchTokens();
    } catch (err) {
      addToast({
        title: 'Ошибка создания токена',
        description: err instanceof Error ? err.message : 'Не удалось создать токен',
        variant: 'danger',
      });
    } finally {
      setCreating(false);
    }
  };

  // ─── Reveal (copy again anytime) ─────────────────────────────────────────

  const handleRevealCopy = async (token: McpToken) => {
    try {
      const { token: plain } = await apiPost<{ token: string }>(`/mcp-tokens/${token.id}/reveal`, {});
      await handleCopy(token.id, plain, 'Токен скопирован');
    } catch (err) {
      addToast({
        title: 'Не удалось показать токен',
        description: err instanceof Error ? err.message : '',
        variant: 'danger',
      });
    }
  };

  // ─── Delete ──────────────────────────────────────────────────────────────

  const handleDelete = async (token: McpToken) => {
    if (!window.confirm(`Удалить токен «${token.name}»? MCP-доступ по нему сразу перестанет работать.`)) {
      return;
    }
    setDeletingId(token.id);
    try {
      await apiDelete<void>(`/mcp-tokens/${token.id}`);
      addToast({ title: 'Токен удалён', variant: 'success' });
      fetchTokens();
    } catch (err) {
      addToast({
        title: 'Ошибка удаления',
        description: err instanceof Error ? err.message : '',
        variant: 'danger',
      });
    } finally {
      setDeletingId(null);
    }
  };

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">MCP-доступ</h2>
        <p className="text-sm text-muted-foreground">
          Токены для подключения агентов к новостям в NewsRadar.
        </p>
      </div>

      {/* Endpoint */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Link2 className="h-5 w-5" />
            Адрес MCP-сервера
          </CardTitle>
          <CardDescription>
            В настройках агента выберите Streamable HTTP, вставьте этот адрес и передайте
            токен в заголовке Authorization как Bearer-токен.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-2">
            <Input value={endpointUrl} readOnly className="font-mono text-sm" />
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleCopy('endpoint', endpointUrl, 'Endpoint скопирован')}
            >
              {copiedId === 'endpoint' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              <span className="ml-1">Копировать</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Create */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5" />
            Новый токен
          </CardTitle>
          <CardDescription>
            Новый токен даёт право читать новости этого рабочего пространства.
            Чтобы отозвать доступ, удалите токен из списка ниже.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_180px]">
            <div className="space-y-1.5">
              <Label>Название</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Например: MCP на домашнем сервере"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Срок действия</Label>
              <Select value={expiry} onValueChange={setExpiry}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPIRY_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <Button onClick={handleCreate} disabled={creating || !name.trim()} size="sm">
            <Plus className="h-4 w-4 mr-1" />
            {creating ? 'Создание…' : 'Сгенерировать токен'}
          </Button>

          {createdToken && (
            <div className="rounded-lg border border-accent/40 bg-accent-light/40 p-4 space-y-2">
              <p className="text-sm font-medium">
                Токен «{createdToken.name}» создан — скопируйте его сейчас
              </p>
              <div className="flex items-center gap-2">
                <Input value={createdToken.token} readOnly className="font-mono text-sm" />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleCopy('created', createdToken.token, 'Токен скопирован')}
                >
                  {copiedId === 'created' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  <span className="ml-1">Копировать</span>
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Токен также можно скопировать позже кнопкой «Копировать» в списке ниже.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* List */}
      <Card>
        <CardHeader>
          <CardTitle>Ваши токены</CardTitle>
          <CardDescription>
            {loading
              ? 'Загрузка…'
              : tokens.length === 0
                ? 'Токенов пока нет — создайте первый выше'
                : `Всего токенов: ${tokens.length}`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!loading &&
            tokens.map((token) => (
              <div
                key={token.id}
                className="flex flex-col gap-3 rounded-lg border border-border/60 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-medium">{token.name}</p>
                    <Badge variant="default" className="font-mono text-[10px]">
                      {token.tokenPrefix}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Создан {formatDate(token.createdAt)}
                    {' · '}Использован: {token.lastUsedAt ? formatDate(token.lastUsedAt) : 'ещё не использовался'}
                    {' · '}Истекает: {token.expiresAt ? formatDate(token.expiresAt) : 'без срока'}
                  </p>
                  <div className="mt-1.5 flex gap-1 flex-wrap">
                    {token.scopes.map((scope) => (
                      <Badge key={scope} variant="default" className="text-[10px]">
                        {scope}
                      </Badge>
                    ))}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button variant="outline" size="sm" onClick={() => handleRevealCopy(token)}>
                    <Copy className="h-4 w-4 mr-1" />
                    Копировать
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleDelete(token)}
                    disabled={deletingId === token.id}
                    title="Удалить токен"
                  >
                    <Trash2 className="h-4 w-4 text-danger" />
                  </Button>
                </div>
              </div>
            ))}
        </CardContent>
      </Card>
    </div>
  );
}
