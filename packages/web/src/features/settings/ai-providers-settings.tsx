import { useState, useEffect, useCallback, useRef } from 'react';
import { apiGet, apiPost, apiPut, apiDelete } from '@shared/api/client';
import { useAuthStore } from '@shared/stores/auth-store';
import { Card, CardContent } from '@shared/ui/card';
import { Button } from '@shared/ui/button';
import { Input } from '@shared/ui/input';
import { Badge } from '@shared/ui/badge';
import { cn } from '@shared/lib/utils';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@shared/ui/dialog';
import { Switch } from '@shared/ui/switch';
import { Label } from '@shared/ui/label';
import { Skeleton } from '@shared/ui/skeleton';
import { useToast } from '@shared/ui/toast';
import {
  Cpu,
  Plus,
  Trash2,
  Check,
  Pencil,
  Zap,
  Globe,
  TestTube2,
  XCircle,
  Save,
} from 'lucide-react';

// ─── Types ───────────────────────────────────────────────────────────────────

type ProviderSlug = 'openai' | 'anthropic' | 'openrouter' | 'google' | 'xai';
type ProviderMode = 'platform' | 'byok' | 'oauth';

interface AIProvider {
  id: string;
  name: string;
  type: ProviderMode;
  provider: ProviderSlug;
  baseUrl?: string;
  hasKey?: boolean;
  model: string;
  isActive: boolean;
  assignedTo?: string[];
  createdAt?: string;
  updatedAt?: string;
}

interface ProviderFormData {
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  isActive: boolean;
  assignedTo: string[];
}

interface TestResult {
  success: boolean;
  message?: string;
}

interface ProviderModel {
  id: string;
  label: string;
}

interface ProviderCatalog {
  models: ProviderModel[];
  baseUrl?: string;
}

const PROCESS_OPTIONS = [
  { value: 'search', label: 'Сбор / Поиск' },
  { value: 'translation', label: 'Перевод' },
  { value: 'scoring', label: 'Скоринг' },
  { value: 'generation', label: 'Генерация' },
  { value: 'deepsearch', label: 'Глубокий поиск' },
];

// ─── Constants ───────────────────────────────────────────────────────────────

const DEFAULT_BASE_URLS: Record<ProviderSlug, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  google: 'https://generativelanguage.googleapis.com/v1',
  xai: 'https://api.x.ai/v1',
};

const EMPTY_FORM: ProviderFormData = {
  name: '',
  baseUrl: '',
  apiKey: '',
  model: '',
  isActive: true,
  assignedTo: [],
};

// ─── Component ───────────────────────────────────────────────────────────────

export function AIProvidersSettings() {
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<AIProvider | null>(null);
  const [form, setForm] = useState<ProviderFormData>({ ...EMPTY_FORM });
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<ProviderCatalog | null>(null);
  const [modelFilter, setModelFilter] = useState('');
  const [catalogError, setCatalogError] = useState('');
  const [loadingModels, setLoadingModels] = useState(false);
  const catalogRequest = useRef(0);

  const { addToast } = useToast();
  const workspaceId = useAuthStore((s) => s.workspace_id);
  const originalBaseUrl = editingProvider
    ? editingProvider.baseUrl || DEFAULT_BASE_URLS[editingProvider.provider]
    : '';
  const endpointChanged = form.baseUrl.trim() !== originalBaseUrl;
  const canUseSavedKey = Boolean(editingProvider?.hasKey && !endpointChanged);
  const canCheckConnection = Boolean(form.baseUrl.trim() && (form.apiKey.trim() || canUseSavedKey));
  const modelQuery = modelFilter.trim().toLowerCase();
  const visibleModels = catalog?.models.filter(({ id, label }) =>
    id.toLowerCase().includes(modelQuery) || label.toLowerCase().includes(modelQuery),
  );

  // ─── Fetch providers ─────────────────────────────────────────────────────

  const fetchProviders = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    try {
      const data = await apiGet<AIProvider[]>('/ai-providers');
      // Normalize: ensure assignedTo is always an array (backend field is assigned_to)
      const normalized = (Array.isArray(data) ? data : []).map((p) => {
        const raw = p as unknown as Record<string, unknown>;
        return {
          ...p,
          assignedTo: (raw.assignedTo ?? raw.assigned_to ?? []) as string[],
        };
      });
      setProviders(normalized);
    } catch {
      addToast({ title: 'Не удалось загрузить подключения', variant: 'danger' });
    } finally {
      setLoading(false);
    }
  }, [workspaceId, addToast]);

  useEffect(() => {
    fetchProviders();
  }, [fetchProviders]);

  // ─── Dialog helpers ──────────────────────────────────────────────────────

  const openAddDialog = () => {
    setEditingProvider(null);
    setForm({ ...EMPTY_FORM });
    setDialogOpen(true);
  };

  const openEditDialog = (provider: AIProvider) => {
    setEditingProvider(provider);
    setForm({
      name: provider.name,
      baseUrl: provider.baseUrl || DEFAULT_BASE_URLS[provider.provider],
      apiKey: '',
      model: provider.model,
      isActive: provider.isActive,
      assignedTo: provider.assignedTo || [],
    });
    setDialogOpen(true);
  };

  const closeDialog = () => {
    setDialogOpen(false);
    setEditingProvider(null);
    setForm({ ...EMPTY_FORM });
    clearCatalog();
  };

  const clearCatalog = () => {
    catalogRequest.current += 1;
    setCatalog(null);
    setModelFilter('');
    setCatalogError('');
    setLoadingModels(false);
  };

  const handleLoadModels = async () => {
    clearCatalog();
    const request = catalogRequest.current;
    setLoadingModels(true);
    try {
      const result = await apiPost<ProviderCatalog>('/ai-providers/models', {
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey.trim() || undefined,
        providerId: editingProvider?.id,
      });
      if (request === catalogRequest.current) setCatalog(result);
    } catch (err) {
      if (request === catalogRequest.current) {
        setCatalogError(err instanceof Error ? err.message : 'Не удалось загрузить модели');
      }
    } finally {
      if (request === catalogRequest.current) setLoadingModels(false);
    }
  };

  // ─── Save ────────────────────────────────────────────────────────────────

  const handleSave = async () => {
    if (!canCheckConnection || !form.model.trim()) {
      addToast({
        title: 'Заполните обязательные поля',
        description: 'Укажи адрес API, ключ и модель',
        variant: 'warning',
      });
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim() || undefined,
        baseUrl: endpointChanged ? form.baseUrl.trim() : undefined,
        apiKey: form.apiKey.trim() || undefined,
        model: form.model.trim(),
        isActive: form.isActive,
        assignedTo: form.assignedTo,
      };

      if (editingProvider) {
        await apiPut<AIProvider, typeof payload>(
          `/ai-providers/${editingProvider.id}`,
          payload
        );
        addToast({ title: 'Провайдер обновлён', variant: 'success' });
      } else {
        await apiPost<AIProvider, typeof payload>('/ai-providers', payload);
        addToast({ title: 'Провайдер добавлен', variant: 'success' });
      }

      closeDialog();
      fetchProviders();
    } catch (err) {
      addToast({
        title: 'Ошибка',
        description: err instanceof Error ? err.message : 'Не удалось сохранить',
        variant: 'danger',
      });
    } finally {
      setSaving(false);
    }
  };

  // ─── Delete ──────────────────────────────────────────────────────────────

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await apiDelete<void>(`/ai-providers/${id}`);
      addToast({ title: 'Провайдер удалён', variant: 'success' });
      fetchProviders();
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

  // ─── Test connection ─────────────────────────────────────────────────────

  const handleTest = async (id: string) => {
    setTestingId(id);
    setTestResults((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });

    try {
      const result = await apiPost<TestResult>(`/ai-providers/${id}/test`, {});
      setTestResults((prev) => ({
        ...prev,
        [id]: { success: result.success, message: result.message },
      }));
      addToast({
        title: result.success ? 'Подключение успешно' : 'Подключение не удалось',
        description: result.message,
        variant: result.success ? 'success' : 'danger',
      });
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [id]: { success: false, message: err instanceof Error ? err.message : 'Ошибка' },
      }));
    } finally {
      setTestingId(null);
    }
  };

  // ─── Inline process assignment save ──────────────────────────────────────

  const handleSaveAssignments = async (provider: AIProvider) => {
    try {
      await apiPut<AIProvider, Partial<AIProvider>>(`/ai-providers/${provider.id}`, {
        assignedTo: provider.assignedTo || [],
      });
      addToast({ title: 'Конфигурация сохранена', variant: 'success' });
    } catch (err) {
      addToast({
        title: 'Ошибка',
        description: err instanceof Error ? err.message : 'Не удалось сохранить',
        variant: 'danger',
      });
    }
  };

  // ─── Toggle active ──────────────────────────────────────────────────────

  const handleToggleActive = async (provider: AIProvider) => {
    try {
      await apiPut<AIProvider, Partial<AIProvider>>(`/ai-providers/${provider.id}`, {
        isActive: !provider.isActive,
      });
      fetchProviders();
    } catch (err) {
      addToast({
        title: 'Ошибка',
        description: err instanceof Error ? err.message : '',
        variant: 'danger',
      });
    }
  };

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">AI провайдеры</h2>
          <p className="text-sm text-muted-foreground">
            Управление подключениями к AI-сервисам для генерации контента
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                const connections = providers.filter((p) => p.type !== 'oauth');
                for (const p of connections) {
                  await apiPut<AIProvider, Partial<AIProvider>>(`/ai-providers/${p.id}`, {
                    assignedTo: p.assignedTo || [],
                    isActive: p.isActive,
                  });
                }
                addToast({ title: 'Конфигурация сохранена', description: `Сохранено ${connections.length} провайдеров`, variant: 'success' });
              } catch (err) {
                addToast({ title: 'Ошибка', description: err instanceof Error ? err.message : '', variant: 'danger' });
              }
            }}
            disabled={!providers.some((provider) => provider.type !== 'oauth')}
          >
            <Save className="h-4 w-4 mr-1" />
            Сохранить всё
          </Button>
          <Button onClick={openAddDialog} size="sm">
            <Plus className="h-4 w-4 mr-1" />
            Добавить
          </Button>
        </div>
      </div>

      {loading && (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Card key={i}>
              <CardContent className="p-4">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-10 w-10 rounded-lg" />
                  <div className="space-y-2 flex-1">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {!loading && providers.length === 0 && (
        <Card>
          <CardContent className="p-8 text-center">
            <Cpu className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
            <p className="text-sm font-medium text-muted-foreground">
              Нет подключённых провайдеров
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              Добавьте AI-провайдер для генерации контента
            </p>
            <Button onClick={openAddDialog} variant="outline" size="sm" className="mt-4">
              <Plus className="h-4 w-4 mr-1" />
              Добавить провайдер
            </Button>
          </CardContent>
        </Card>
      )}

      {!loading && providers.length > 0 && (
        <div className="space-y-3">
          {/* Сводка: какой провайдер сейчас реально обслуживает каждый процесс.
              Если ни один не назначен явно, worker выберет:
              • единственный активный провайдер — на все процессы;
              • если активных несколько — упадёт на env-fallback (PLATFORM_AI_MODEL). */}
          <Card className="bg-muted/40">
            <CardContent className="p-4 space-y-2">
              <div className="flex items-center gap-2">
                <Check className="h-4 w-4 text-success" />
                <p className="text-sm font-semibold">Активные назначения процессов</p>
              </div>
              <p className="text-xs text-muted-foreground">
                Эти провайдеры сейчас вызываются в worker для соответствующего шага пайплайна.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 mt-1">
                {PROCESS_OPTIONS.map((proc) => {
                  const activeProviders = providers.filter(
                    (p) => p.isActive && (p.assignedTo || []).includes(proc.value),
                  );
                  const activeCount = providers.filter((p) => p.isActive).length;
                  const soleActiveProvider =
                    activeCount === 1 ? providers.find((p) => p.isActive) : null;
                  const effectiveProvider =
                    activeProviders.length > 0
                      ? activeProviders[0]
                      : soleActiveProvider ?? null;
                  return (
                    <div
                      key={proc.value}
                      className="rounded-md border border-border/60 bg-background px-3 py-2"
                    >
                      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{proc.label}</p>
                      {effectiveProvider ? (
                        <p className="text-sm font-medium truncate mt-0.5">
                          {effectiveProvider.name}
                          <span className="ml-1 text-[11px] font-normal text-muted-foreground">
                            · {effectiveProvider.model}
                          </span>
                        </p>
                      ) : (
                        <p className="text-sm text-warning mt-0.5">
                          ⚠️ нет активного провайдера (будет env-fallback)
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          {providers.map((provider) => {
            if (provider.type === 'oauth') {
              return (
                <Card key={provider.id}>
                  <CardContent className="flex items-center justify-between gap-3 p-4">
                    <div>
                      <p className="text-sm font-medium">{provider.name}</p>
                      <p className="text-xs text-muted-foreground">Подключение по подписке отключено</p>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => handleDelete(provider.id)} disabled={deletingId === provider.id} title="Удалить">
                      <Trash2 className="h-4 w-4 text-danger" />
                    </Button>
                  </CardContent>
                </Card>
              );
            }
            const assignedProcesses = provider.assignedTo || [];
            const isUnassigned = assignedProcesses.length === 0;
            const isSoleActive = providers.filter((p) => p.isActive).length === 1 && provider.isActive;
            const testResult = testResults[provider.id];
            const isTesting = testingId === provider.id;
            const isDeleting = deletingId === provider.id;

            return (
              <Card key={provider.id} className="hover:shadow-md transition-all overflow-hidden">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0 overflow-hidden">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent-light text-accent">
                        <Cpu className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 overflow-hidden">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-sm font-medium truncate">{provider.name}</p>
                          <Badge variant={provider.isActive ? 'success' : 'default'} className="text-[10px] shrink-0">
                            {provider.isActive ? 'Активен' : 'Выключен'}
                          </Badge>
                          {/* Предупреждение о неоднозначности: провайдер активен, но не назначен ни на один процесс,
                              при этом есть другие активные провайдеры. Worker упадёт на env-fallback, и в OpenRouter
                              прилетит модель не из этого провайдера. */}
                          {isUnassigned && providers.filter((p) => p.isActive).length > 1 && (
                            <Badge variant="warning" className="text-[10px] shrink-0" title="Провайдер активен, но не назначен ни на один процесс. Worker будет использовать другой провайдер или env-fallback.">
                              не назначен
                            </Badge>
                          )}
                          {/* Если это единственный активный провайдер, worker автоматически назначит его на все процессы (backfillLegacyAssignments). */}
                          {isUnassigned && isSoleActive && (
                            <Badge variant="default" className="text-[10px] shrink-0" title="Единственный активный провайдер — worker автоматически использует его для всех процессов.">
                              авто-назначение
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground">
                          <Globe className="h-3 w-3 shrink-0" />
                          <span className="truncate">{provider.model}</span>
                        </div>
                        {provider.baseUrl && (
                          <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground">
                            <Zap className="h-3 w-3 shrink-0" />
                            <span className="truncate">{provider.baseUrl}</span>
                          </div>
                        )}
                        {/* Assigned processes — always visible */}
                        <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                          <span className="text-[10px] text-muted-foreground mr-0.5">Процессы:</span>
                          {PROCESS_OPTIONS.map((proc) => {
                            const isAssigned = (provider.assignedTo || []).includes(proc.value);
                            return (
                              <button
                                key={proc.value}
                                type="button"
                                onClick={() => {
                                  setProviders((prev) =>
                                    prev.map((p) =>
                                      p.id === provider.id
                                        ? {
                                            ...p,
                                            assignedTo: isAssigned
                                              ? (p.assignedTo || []).filter((v) => v !== proc.value)
                                              : [...(p.assignedTo || []), proc.value],
                                          }
                                        : p
                                    )
                                  );
                                }}
                                className={cn(
                                  'rounded-full border px-2 py-0.5 text-[10px] font-medium transition-all',
                                  isAssigned
                                    ? 'border-accent bg-accent/10 text-accent'
                                    : 'border-border/50 text-muted-foreground/60 hover:bg-muted'
                                )}
                              >
                                {proc.label}
                              </button>
                            );
                          })}
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-5 px-1.5 text-[10px]"
                            onClick={() => handleSaveAssignments(provider)}
                            title="Сохранить назначения"
                          >
                            <Save className="h-3 w-3" />
                          </Button>
                        </div>
                        {testResult && (
                          <div className="mt-1 flex items-center gap-1">
                            {testResult.success ? (
                              <Check className="h-3 w-3 text-success shrink-0" />
                            ) : (
                              <XCircle className="h-3 w-3 text-danger shrink-0" />
                            )}
                            <span className={`text-xs ${testResult.success ? 'text-success' : 'text-danger'}`}>
                              {testResult.message || (testResult.success ? 'OK' : 'Ошибка')}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between border-t border-border/50 pt-3">
                    <div className="flex items-center gap-1.5">
                      <Label htmlFor={`active-${provider.id}`} className="text-xs text-muted-foreground cursor-pointer">
                        Вкл
                      </Label>
                      <Switch
                        id={`active-${provider.id}`}
                        checked={provider.isActive}
                        onCheckedChange={() => handleToggleActive(provider)}
                      />
                    </div>
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="sm" onClick={() => handleTest(provider.id)} disabled={isTesting} title="Проверить">
                        <TestTube2 className={`h-4 w-4 ${isTesting ? 'animate-pulse' : ''}`} />
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => openEditDialog(provider)} title="Редактировать">
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => handleDelete(provider.id)} disabled={isDeleting} title="Удалить">
                        <Trash2 className="h-4 w-4 text-danger" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Add / Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={(open) => { if (!open) closeDialog(); }}>
        <DialogContent className="max-h-[90dvh] w-[calc(100%_-_2rem)] overflow-y-auto sm:max-w-lg" aria-describedby={undefined}>
          <DialogHeader className="pr-6">
            <DialogTitle>
              {editingProvider ? 'Редактировать провайдер' : 'Добавить провайдер'}
            </DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!saving) void handleSave();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="provider-url">Адрес API</Label>
              <Input
                id="provider-url"
                type="url"
                value={form.baseUrl}
                onChange={(e) => {
                  clearCatalog();
                  setForm((prev) => ({ ...prev, baseUrl: e.target.value, apiKey: '' }));
                }}
                placeholder="https://openrouter.ai/api/v1"
                autoComplete="off"
                maxLength={2048}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="provider-api-key">API-ключ</Label>
              <Input
                id="provider-api-key"
                type="password"
                value={form.apiKey}
                onChange={(e) => {
                  clearCatalog();
                  setForm((prev) => ({ ...prev, apiKey: e.target.value }));
                }}
                autoComplete="new-password"
                placeholder={canUseSavedKey ? 'Используется сохранённый ключ' : 'Вставь ключ провайдера'}
                maxLength={4096}
              />
            </div>
            <div className="space-y-2">
              <Button type="button" variant="outline" size="sm" onClick={handleLoadModels} disabled={!canCheckConnection || loadingModels || saving}>
                <TestTube2 className="mr-1.5 h-4 w-4" />
                {loadingModels ? 'Загружаю модели…' : 'Проверить и загрузить модели'}
              </Button>
              {catalogError && <p role="alert" className="text-xs text-danger">{catalogError}</p>}
              {catalog && (
                <p role="status" className="text-xs text-muted-foreground">
                  {catalog.models.length ? `Получено моделей: ${catalog.models.length}` : 'Провайдер вернул пустой список. Введи ID модели вручную.'}
                </p>
              )}
              {catalog?.baseUrl && catalog.baseUrl !== form.baseUrl.trim().replace(/\/+$/, '') && (
                <p className="break-all text-xs text-muted-foreground">Адрес API для этого подключения: {catalog.baseUrl}</p>
              )}
              {catalog && catalog.models.length > 0 && visibleModels && (
                <div className="space-y-2">
                  <Input
                    aria-label="Поиск по списку моделей"
                    placeholder="Поиск по названию или ID"
                    value={modelFilter}
                    onChange={(e) => setModelFilter(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
                  />
                  <select
                    aria-label="Выбрать модель из списка"
                    className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm"
                    value={visibleModels.some(({ id }) => id === form.model) ? form.model : ''}
                    disabled={visibleModels.length === 0}
                    onChange={(e) => setForm((prev) => ({ ...prev, model: e.target.value }))}
                  >
                    <option value="" disabled>{visibleModels.length ? 'Выбери модель из списка' : 'По этому запросу моделей нет'}</option>
                    {visibleModels.map(({ id, label }) => (
                      <option key={id} value={id}>{label === id ? id : `${label} · ${id}`}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="provider-model">ID модели</Label>
              <Input id="provider-model" value={form.model} maxLength={255} onChange={(e) => setForm((prev) => ({ ...prev, model: e.target.value }))} placeholder="Можно ввести вручную" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="provider-name">Название подключения</Label>
              <Input id="provider-name" value={form.name} maxLength={100} onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))} placeholder="Необязательно" />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="space-y-0.5">
                <Label htmlFor="provider-active">Активен</Label>
                <p className="text-xs text-muted-foreground">Включить провайдер для использования</p>
              </div>
              <Switch id="provider-active" checked={form.isActive} onCheckedChange={(checked) => setForm((prev) => ({ ...prev, isActive: checked }))} />
            </div>

            <div className="space-y-2">
              <Label>Назначить на процессы</Label>
              <p className="text-xs text-muted-foreground">Выберите, для каких процессов использовать этого провайдера</p>
              <div className="flex flex-wrap gap-2">
                {PROCESS_OPTIONS.map((proc) => {
                  const isActive = form.assignedTo.includes(proc.value);
                  return (
                    <button
                      key={proc.value}
                      type="button"
                      onClick={() => {
                        setForm((prev) => ({
                          ...prev,
                          assignedTo: isActive
                            ? prev.assignedTo.filter((p) => p !== proc.value)
                            : [...prev.assignedTo, proc.value],
                        }));
                      }}
                      className={cn(
                        'rounded-full border px-3 py-1.5 text-xs font-medium transition-all',
                        isActive
                          ? 'border-accent bg-accent-light text-accent'
                          : 'border-border text-muted-foreground hover:bg-muted'
                      )}
                    >
                      {proc.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={closeDialog}>Отмена</Button>
              <Button type="submit" disabled={saving || !canCheckConnection || !form.model.trim()}>
                {saving ? 'Сохранение...' : editingProvider ? 'Сохранить' : 'Добавить'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
