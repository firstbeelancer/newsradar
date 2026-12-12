import { useEffect, useState, useCallback } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@shared/ui/button';
import { Card, CardContent } from '@shared/ui/card';
import { Skeleton } from '@shared/ui/skeleton';
import { Input } from '@shared/ui/input';
import { useAgentsStore } from '@shared/stores/agents-store';
import { useGenerationStore } from '@shared/stores/generation-store';
import { useSourcesStore } from '@shared/stores/sources-store';
import { useToast } from '@shared/ui/toast';
import { articlesApi, deepsearchApi, scoringApi, type Article, type ArticleFilters } from '@shared/api/client';
import { ArticleCard } from './article-card';
import { FeedFilters, type FeedFiltersState } from './feed-filters';
import {
  Newspaper,
  Search,
  Loader2,
  ArrowLeft,
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  CheckSquare,
  RefreshCw,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';

const PAGE_SIZE = 20;

function useArticlesInfinite(filters: ArticleFilters, searchQuery: string) {
  return useInfiniteQuery({
    queryKey: ['articles', filters, searchQuery],
    queryFn: async ({ pageParam }) => {
      return articlesApi.list(
        { ...filters, search: searchQuery.trim() || undefined },
        pageParam as string | undefined,
        PAGE_SIZE
      );
    },
    getNextPageParam: (lastPage) => {
      return lastPage.has_more ? (lastPage.next_cursor ?? undefined) : undefined;
    },
    initialPageParam: undefined as string | undefined,
    staleTime: 60_000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
  });
}

export function FeedPage() {
  const navigate = useNavigate();
  const routeParams = useParams({ strict: false });
  const agentIdFromRoute = (routeParams as Record<string, string> | undefined)?.agentId;

  const queryClient = useQueryClient();
  const { agents, fetchAgents, collectAgent } = useAgentsStore();
  const { sources, fetchSources, fetchSourcesByAgent } = useSourcesStore();
  const {
    selectedArticleIds,
    selectedArticleSnapshots,
    setGenerationType,
    setSelectedAgentId,
    setSelectedArticleIds,
    setSelectedArticles,
    toggleSelectedArticle,
    clearSelectedArticles,
    resetGeneration,
  } = useGenerationStore();
  const { addToast } = useToast();

  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'date' | 'score'>(agentIdFromRoute ? 'score' : 'date');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [filters, setFilters] = useState<FeedFiltersState>({
    agentId: agentIdFromRoute ?? '',
    sourceId: '',
    minScore: '',
    chip: '',
    onlyMatchedTags: false,
    includeFiltered: false,
    favoritesOnly: false,
  });
  const [isSelectingAll, setIsSelectingAll] = useState(false);
  const [agentCollectLoading, setAgentCollectLoading] = useState(false);
  const [agentRescoreLoading, setAgentRescoreLoading] = useState(false);

  useEffect(() => {
    fetchAgents();
  }, [fetchAgents]);

  useEffect(() => {
    if (filters.agentId) {
      void fetchSourcesByAgent(filters.agentId);
    } else {
      void fetchSources();
    }
  }, [fetchSources, fetchSourcesByAgent, filters.agentId]);

  useEffect(() => {
    if (agentIdFromRoute) {
      setFilters((f) => ({ ...f, agentId: agentIdFromRoute, sourceId: '', chip: '', includeFiltered: false }));
      setSortBy('score');
      setSortOrder('desc');
    }
  }, [agentIdFromRoute]);

  const parsedMinScore = filters.minScore ? Number(filters.minScore) : undefined;
  const articleFilters: ArticleFilters = {
    agent_id: filters.agentId || undefined,
    source_id: filters.sourceId || undefined,
    min_score: parsedMinScore && Number.isFinite(parsedMinScore) ? parsedMinScore : undefined,
    chip: filters.chip || undefined,
    only_matched_tags: filters.onlyMatchedTags || undefined,
    include_filtered: filters.includeFiltered || undefined,
    favorites_only: filters.favoritesOnly || undefined,
    sort_by: sortBy,
    sort_order: sortOrder,
  };

  const {
    data,
    isLoading,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    error,
  } = useArticlesInfinite(articleFilters, search);

  const articles: Article[] = data?.pages.flatMap((p) => p.data) ?? [];

  // Infinite scroll observer
  const observerRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !hasNextPage || isFetchingNextPage) return;

      const observer = new IntersectionObserver(
        (entries) => {
          if (entries[0].isIntersecting) {
            fetchNextPage();
          }
        },
        { rootMargin: '200px' }
      );

      observer.observe(node);
      return () => observer.disconnect();
    },
    [hasNextPage, isFetchingNextPage, fetchNextPage]
  );

  const agentName = agents.find((a) => a.id === filters.agentId)?.name;

  // Кнопка «Собрать» на странице агента. Не требует диалога «Все агенты / один агент»:
  // если пользователь зашёл в конкретного агента, он ожидает собрать именно его.
  const handleCollectAgent = useCallback(async () => {
    if (!filters.agentId || agentCollectLoading) return;
    setAgentCollectLoading(true);
    try {
      await collectAgent(filters.agentId);
      addToast({
        title: 'Сбор запущен',
        description: `${agentName ?? 'Агент'} собирает новости. Следи за статус-баром и журналом.`,
        variant: 'success',
      });
    } catch (error) {
      addToast({
        title: 'Не удалось запустить сбор',
        description: error instanceof Error ? error.message : 'Попробуй ещё раз',
        variant: 'danger',
      });
    } finally {
      setAgentCollectLoading(false);
    }
  }, [addToast, agentCollectLoading, agentName, collectAgent, filters.agentId]);

  const handleRescoreAgent = useCallback(async () => {
    if (!filters.agentId || agentRescoreLoading) return;
    setAgentRescoreLoading(true);
    try {
      const result = await scoringApi.recalculate(filters.agentId);
      addToast({
        title: 'Перескоринг запущен',
        description: `В очереди на пересчёт для «${agentName ?? 'агента'}»: ${result.articlesQueued} новостей.`,
        variant: 'success',
      });
      window.dispatchEvent(new Event('newsradar:refresh'));
    } catch (error) {
      addToast({
        title: 'Не удалось запустить перескоринг',
        description: error instanceof Error ? error.message : 'Попробуй ещё раз',
        variant: 'danger',
      });
    } finally {
      setAgentRescoreLoading(false);
    }
  }, [addToast, agentName, agentRescoreLoading, filters.agentId]);
  const selectedArticlesVisible = articles.filter((article) => selectedArticleIds.includes(article.id));
  const hasVisibleSelection = selectedArticlesVisible.length > 0;
  const selectedCount = selectedArticleIds.length;

  const handleToggleArticleSelection = useCallback((article: Article) => {
    toggleSelectedArticle(article);
  }, [toggleSelectedArticle]);

  const handleSelectVisible = useCallback(() => {
    const existing = new Map(selectedArticleSnapshots.map((article) => [article.id, article]));
    for (const article of articles) {
      existing.set(article.id, article);
    }
    setSelectedArticles([...existing.values()]);
  }, [articles, selectedArticleSnapshots, setSelectedArticles]);

  const handleSelectAllMatching = useCallback(async () => {
    setIsSelectingAll(true);
    try {
      const result = await articlesApi.selection({
        ...articleFilters,
        search: search.trim() || undefined,
      }, 200);
      setSelectedArticleIds(result.article_ids);
      if (result.capped) {
        addToast({
          title: `Выбрано ${result.selected_count} новостей`,
          description: `Подборка ограничена первыми ${result.max_ids} новостями по текущему фильтру, чтобы не перегружать браузер.`,
          variant: 'warning',
        });
      } else {
        addToast({
          title: `Выбрано ${result.selected_count} новостей`,
          description: 'Подборка собрана по текущему фильтру ленты.',
          variant: 'success',
        });
      }
    } catch (error) {
      addToast({
        title: 'Не удалось выбрать новости',
        description: error instanceof Error ? error.message : 'Ошибка выборки по текущему фильтру',
        variant: 'danger',
      });
    } finally {
      setIsSelectingAll(false);
    }
  }, [addToast, articleFilters, search, setSelectedArticleIds]);

  const handleGenerateDigest = useCallback(() => {
    if (selectedArticleIds.length === 0) return;
    setGenerationType('digest');
    setSelectedAgentId(filters.agentId || null);
    navigate({ to: '/generation' });
  }, [filters.agentId, navigate, selectedArticleIds.length, setGenerationType, setSelectedAgentId]);

  const handleGenerateSelectedPost = useCallback(() => {
    const firstSelectedId = selectedArticleIds[0];
    if (!firstSelectedId) return;

    const selectedArticle =
      selectedArticleSnapshots.find((article) => article.id === firstSelectedId)
      ?? articles.find((article) => article.id === firstSelectedId);

    if (selectedArticle) {
      setSelectedArticles([selectedArticle]);
      setSelectedAgentId(selectedArticle.agent_id || null);
    } else {
      setSelectedArticleIds([firstSelectedId]);
      setSelectedAgentId(filters.agentId || null);
    }

    if (selectedArticleIds.length > 1) {
      addToast({
        title: 'Для поста взята первая новость',
        description: 'Для нескольких новостей используй дайджест.',
        variant: 'warning',
      });
    }

    setGenerationType('post');
    navigate({ to: '/generation' });
  }, [
    addToast,
    articles,
    filters.agentId,
    navigate,
    selectedArticleIds,
    selectedArticleSnapshots,
    setGenerationType,
    setSelectedAgentId,
    setSelectedArticleIds,
    setSelectedArticles,
  ]);

  const handleDeepSearch = useCallback(async (article: Article) => {
    try {
      const result = await deepsearchApi.start({
        article_id: article.id,
        agent_id: article.agent_id || undefined,
      });
      await queryClient.invalidateQueries({ queryKey: ['history', 'deepsearch'] });
      addToast({
        title: 'DeepSearch запущен',
        description: `Операция ${result.op_id} уже в работе. Смотри статус-бар и журнал событий.`,
        variant: 'success',
      });
    } catch (error) {
      addToast({
        title: 'Ошибка DeepSearch',
        description: error instanceof Error ? error.message : 'Не удалось запустить DeepSearch',
        variant: 'danger',
      });
    }
  }, [addToast, queryClient]);

  const handleToggleFavorite = useCallback(async (id: string, isFavorite?: boolean) => {
    const newValue = !(isFavorite ?? false);

    // Optimistic update: instantly flip is_favorite in React Query cache
    queryClient.setQueryData(['articles', articleFilters, search], (old: typeof data) => {
      if (!old?.pages) return old;
      return {
        ...old,
        pages: old.pages.map((page) => ({
          ...page,
          data: page.data.map((a: Article) =>
            a.id === id ? { ...a, is_favorite: newValue } : a
          ),
        })),
      };
    });

    try {
      if (newValue) {
        await articlesApi.favorite(id);
      } else {
        await articlesApi.unfavorite(id);
      }
    } catch {
      // Rollback on error
      queryClient.setQueryData(['articles', articleFilters, search], (old: typeof data) => {
        if (!old?.pages) return old;
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            data: page.data.map((a: Article) =>
              a.id === id ? { ...a, is_favorite: !newValue } : a
            ),
          })),
        };
      });
      addToast({ title: 'Ошибка', description: 'Не удалось изменить избранное', variant: 'danger' });
    }
  }, [articleFilters, search, queryClient, addToast]);

  const handleGeneratePost = useCallback((article: Article) => {
    resetGeneration();
    setGenerationType('post');
    setSelectedAgentId(article.agent_id || null);
    setSelectedArticles([article]);
    navigate({ to: '/generation' });
  }, [navigate, resetGeneration, setGenerationType, setSelectedAgentId, setSelectedArticles]);

  const handleRetranslate = useCallback(async (article: Article) => {
    try {
      await articlesApi.retranslate(article.id);
      window.dispatchEvent(new Event('newsradar:refresh'));
      void queryClient.invalidateQueries({ queryKey: ['history', 'full-translations'] });
      addToast({
        title: 'Полный перевод в очереди',
        description: `«${article.title.slice(0, 60)}…» появится в История → Переводы.`,
        variant: 'success',
      });
    } catch (error) {
      addToast({
        title: 'Ошибка перевода',
        description: error instanceof Error ? error.message : 'Не удалось запустить полный перевод',
        variant: 'danger',
      });
    }
  }, [addToast, queryClient]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="nr-surface rounded-3xl p-4 sm:p-5">
        <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {filters.agentId && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setFilters((f) => ({ ...f, agentId: '' }))}
                className="rounded-xl"
              >
                <ArrowLeft className="h-4 w-4" />
              </Button>
            )}
            <div>
              <h1 className="nr-page-title">
                {agentName ? agentName : 'Лента новостей'}
              </h1>
              <p className="mt-1.5 text-[12.5px] font-medium tabular-nums text-ink-400">
                {articles.length} новостей в текущей выборке
              </p>
            </div>
          </div>
          {/* Кнопка «Собрать» прямо в контексте агента: собирает только его,
              не предлагает выбирать «Все агенты» (это уже есть на дашборде). */}
          {filters.agentId && (
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handleRescoreAgent}
                loading={agentRescoreLoading}
                title={`Пересчитать скоринг новостей агента «${agentName ?? ''}»`}
              >
                <RefreshCw className="h-4 w-4" />
                <span className="hidden sm:inline">Перескорить</span>
              </Button>
              <Button
                size="sm"
                onClick={handleCollectAgent}
                loading={agentCollectLoading}
                title={`Собрать новости для агента «${agentName ?? ''}»`}
              >
                <Zap className="h-4 w-4" />
                Собрать для агента
              </Button>
            </div>
          )}
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-300" />
          <Input
            placeholder="Поиск по новостям..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="rounded-xl pl-10"
          />
        </div>
        </div>
      </div>
        {/* Filters */}
        <FeedFilters agents={agents} sources={sources} filters={filters} onChange={setFilters} />

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={sortBy === 'date' ? 'primary' : 'outline'}
            size="sm"
            onClick={() => {
              if (sortBy === 'date') {
                setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'));
              } else {
                setSortBy('date');
                setSortOrder('desc');
              }
            }}
          >
            {sortOrder === 'desc' && sortBy === 'date' ? <ArrowDownWideNarrow className="h-4 w-4" /> : <ArrowUpWideNarrow className="h-4 w-4" />}
            {sortBy === 'date' && sortOrder === 'desc' ? 'Сначала новые' : sortBy === 'date' && sortOrder === 'asc' ? 'Сначала старые' : 'По дате'}
          </Button>
          <Button
            type="button"
            variant={sortBy === 'score' ? 'primary' : 'outline'}
            size="sm"
            onClick={() => {
              if (sortBy === 'score') {
                setSortOrder((o) => (o === 'desc' ? 'asc' : 'desc'));
              } else {
                setSortBy('score');
                setSortOrder('desc');
              }
            }}
          >
            {sortOrder === 'desc' && sortBy === 'score' ? <ArrowDownWideNarrow className="h-4 w-4" /> : <ArrowUpWideNarrow className="h-4 w-4" />}
            {sortBy === 'score' && sortOrder === 'desc' ? 'Сначала высокий скор' : sortBy === 'score' && sortOrder === 'asc' ? 'Сначала низкий скор' : 'По скору'}
          </Button>
        </div>

      {selectedCount > 0 && (
        <div className="nr-dropdown-glow sticky top-2 z-20 rounded-xl border border-accent/25 bg-white/95 p-3 backdrop-blur">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-semibold">Выбрано новостей: {selectedCount}</p>
              <p className="truncate text-xs text-muted-foreground">
                {hasVisibleSelection
                  ? `В текущей ленте выбрано: ${selectedArticlesVisible.length}`
                  : 'Выбор сохранён, даже если новости скрыты текущим фильтром'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={handleSelectVisible}>
                <CheckSquare className="h-4 w-4" />
                Выбрать видимые
              </Button>
              <Button variant="outline" size="sm" onClick={handleSelectAllMatching} disabled={isSelectingAll}>
                <CheckSquare className="h-4 w-4" />
                {isSelectingAll ? 'Выбираю...' : 'Все по фильтру'}
              </Button>
              <Button variant="outline" size="sm" onClick={handleGenerateSelectedPost}>
                <Sparkles className="h-4 w-4" />
                Пост
              </Button>
              <Button size="sm" onClick={handleGenerateDigest}>
                <Newspaper className="h-4 w-4" />
                Дайджест
              </Button>
              <Button variant="ghost" size="icon-sm" onClick={clearSelectedArticles} title="Очистить выбор">
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Articles list */}
      {isLoading && articles.length === 0 ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      ) : articles.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-accent-light text-accent mb-4">
              <Newspaper className="h-8 w-8" />
            </div>
            <h3 className="text-lg font-semibold">Нет новостей</h3>
            <p className="text-sm text-muted-foreground mt-1 text-center max-w-sm">
              {search
                ? `По запросу "${search}" ничего не найдено`
                : filters.agentId
                  ? 'Нет новостей для этого агента'
                  : 'Новости появятся после первого сбора'}
            </p>
            {search && (
              <Button
                variant="ghost"
                size="sm"
                className="mt-3"
                onClick={() => setSearch('')}
              >
                Сбросить поиск
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {articles.map((article) => (
            <ArticleCard
              key={article.id}
              article={article}
              onToggleFavorite={handleToggleFavorite}
              selectable
              isSelected={selectedArticleIds.includes(article.id)}
              onSelect={() => handleToggleArticleSelection(article)}
              onDeepSearch={handleDeepSearch}
              onGeneratePost={handleGeneratePost}
              onRetranslate={handleRetranslate}
            />
          ))}

          {/* Infinite scroll sentinel */}
          <div ref={observerRef} className="py-4 flex justify-center">
            {isFetchingNextPage && (
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            )}
            {!hasNextPage && articles.length > 0 && (
              <p className="text-xs text-muted-foreground">Все новости загружены</p>
            )}
          </div>
        </div>
      )}

      {error && (
        <Card className="border-danger/30 bg-danger-light">
          <CardContent className="p-4 text-sm text-danger text-center">
            Ошибка загрузки: {error.message}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
