import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@shared/ui/card';
import { Badge } from '@shared/ui/badge';
import { Button } from '@shared/ui/button';
import { Skeleton } from '@shared/ui/skeleton';
import { useArticlesStore } from '@shared/stores/articles-store';
import { useGenerationStore } from '@shared/stores/generation-store';
import { ApiError, articlesApi, deepsearchApi, type DeepSearchResult } from '@shared/api/client';
import { useToast } from '@shared/ui/toast';
import {
  ArrowLeft,
  Bookmark,
  ExternalLink,
  Calendar,
  Bot,
  BarChart3,
  Search,
  Sparkles,
  Loader2,
  Languages,
  Tag,
  Filter,
  TriangleAlert,
} from 'lucide-react';
import { cn, formatDateTime, cleanArticleText } from '@shared/lib/utils';

interface ArticleDetailProps {
  articleId: string;
}

const scoreColor = (score: number): string => {
  if (score >= 75) return 'bg-success-light text-success';
  if (score >= 50) return 'bg-warning-light text-warning';
  return 'bg-muted text-muted-foreground';
};

function clampScore(score: number): number {
  return Math.max(0, Math.min(score, 100));
}

export function ArticleDetail({ articleId }: ArticleDetailProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { addToast } = useToast();
  const { setGenerationType, setSelectedAgentId, setSelectedArticles, resetGeneration } = useGenerationStore();
  const { currentArticle, isLoading, fetchArticle, toggleFavorite } = useArticlesStore();
  const [deepSearchResult, setDeepSearchResult] = useState<DeepSearchResult | null>(null);
  const [isDeepSearchStarting, setIsDeepSearchStarting] = useState(false);
  const [isRetranslating, setIsRetranslating] = useState(false);

  useEffect(() => {
    void fetchArticle(articleId);
  }, [articleId, fetchArticle]);

  useEffect(() => {
    let cancelled = false;

    void deepsearchApi.latestForArticle(articleId)
      .then((result) => {
        if (!cancelled) setDeepSearchResult(result);
      })
      .catch((error) => {
        if (!cancelled && !(error instanceof ApiError && error.status === 404)) {
          setDeepSearchResult(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [articleId]);

  useEffect(() => {
    if (!deepSearchResult || !['queued', 'pending', 'running'].includes(deepSearchResult.status)) return;

    const interval = window.setInterval(() => {
      void deepsearchApi.get(deepSearchResult.id)
        .then(setDeepSearchResult)
        .catch(() => undefined);
    }, 5000);

    return () => window.clearInterval(interval);
  }, [deepSearchResult]);

  if (isLoading && !currentArticle) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-48" />
      </div>
    );
  }

  if (!currentArticle) {
    return (
      <div className="flex flex-col items-center justify-center py-16">
        <p className="text-muted-foreground">Статья не найдена</p>
        <Button variant="ghost" onClick={() => navigate({ to: '/feed' })} className="mt-4">
          <ArrowLeft className="h-4 w-4" />
          Назад к ленте
        </Button>
      </div>
    );
  }

  const scorePercent = Math.round(clampScore(currentArticle.score));
  const scoreLabel = clampScore(currentArticle.score).toFixed(2);
  const description = cleanArticleText(currentArticle.description || currentArticle.ai_summary || '');
  const content = cleanArticleText(currentArticle.content ?? '');
  const originalDescription = cleanArticleText(currentArticle.original_description ?? '');
  const shouldShowContent =
    Boolean(content)
    && content !== description
    && !(
      currentArticle.language === 'ru'
      && Boolean(description)
      && Boolean(originalDescription)
      && content === originalDescription
    );

  const handleDeepSearch = async () => {
    setIsDeepSearchStarting(true);
    try {
      const result = await deepsearchApi.start({
        article_id: currentArticle.id,
        agent_id: currentArticle.agent_id || undefined,
      });
      const resultId = result.result_id ?? result.op_id;
      if (resultId) {
        setDeepSearchResult({
          id: resultId,
          status: result.status,
          query: currentArticle.title,
          report_text: null,
          error: null,
          created_at: new Date().toISOString(),
          started_at: null,
          finished_at: null,
        });
      }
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
    } finally {
      setIsDeepSearchStarting(false);
    }
  };

  const handleGeneratePost = () => {
    resetGeneration();
    setGenerationType('post');
    setSelectedAgentId(currentArticle.agent_id || null);
    setSelectedArticles([currentArticle]);
    navigate({ to: '/generation' });
  };

  const handleRetranslate = async () => {
    setIsRetranslating(true);
    try {
      await articlesApi.retranslate(currentArticle.id);
      window.dispatchEvent(new Event('newsradar:refresh'));
      void queryClient.invalidateQueries({ queryKey: ['history', 'full-translations'] });
      addToast({
        title: 'Полный перевод в очереди',
        description: 'Результат появится в История → Переводы.',
        variant: 'success',
      });
    } catch (error) {
      addToast({
        title: 'Ошибка перевода',
        description: error instanceof Error ? error.message : 'Не удалось запустить полный перевод',
        variant: 'danger',
      });
    } finally {
      setIsRetranslating(false);
    }
  };

  return (
    <div className="space-y-6">
      <Button variant="ghost" size="sm" onClick={() => navigate({ to: '/feed' })} className="-ml-2">
        <ArrowLeft className="h-4 w-4" />
        Лента
      </Button>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-start gap-2">
            <CardTitle className="flex-1 text-lg leading-snug">{currentArticle.title}</CardTitle>
            <Badge className={cn('shrink-0 tabular-nums', scoreColor(currentArticle.score))}>{scorePercent}</Badge>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{currentArticle.source_name}</span>
            <span className="flex items-center gap-1">
              <Calendar className="h-3 w-3" />
              {formatDateTime(currentArticle.published_at)}
            </span>
            {currentArticle.agent_name && (
              <span className="flex items-center gap-1">
                <Bot className="h-3 w-3" />
                {currentArticle.agent_name}
              </span>
            )}
            <span className="flex items-center gap-1">
              <BarChart3 className="h-3 w-3" />
              Скор: {scoreLabel}
            </span>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {description ? (
            <p className="text-sm leading-relaxed text-foreground">{description}</p>
          ) : (
            <p className="text-sm italic text-muted-foreground">Краткое превью пока не сформировано.</p>
          )}

          {shouldShowContent && (
            <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">{content}</div>
          )}

          <div className="grid gap-2 border-t border-border pt-4 sm:flex sm:flex-wrap sm:items-center">
            <Button variant="outline" size="sm" onClick={handleGeneratePost} className="justify-center">
              <Sparkles className="h-4 w-4" />
              Генерация
            </Button>
            <Button
              variant={currentArticle.is_favorite ? 'primary' : 'outline'}
              size="sm"
              onClick={() => toggleFavorite(currentArticle.id)}
              className="justify-center"
            >
              <Bookmark className={cn('h-4 w-4', currentArticle.is_favorite && 'fill-current')} />
              {currentArticle.is_favorite ? 'В избранном' : 'В избранное'}
            </Button>
            <Button variant="outline" size="sm" onClick={handleDeepSearch} className="justify-center">
              {isDeepSearchStarting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
              {deepSearchResult ? 'Обновить DeepSearch' : 'DeepSearch'}
            </Button>
            <Button variant="outline" size="sm" onClick={handleRetranslate} disabled={isRetranslating} className="justify-center">
              {isRetranslating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Languages className="h-4 w-4" />}
              Перевести
            </Button>
            <a href={currentArticle.url} target="_blank" rel="noopener noreferrer" className="block">
              <Button variant="outline" size="sm" className="w-full justify-center">
                <ExternalLink className="h-4 w-4" />
                Открыть оригинал
              </Button>
            </a>
          </div>
        </CardContent>
      </Card>

      {currentArticle.score_detail && Object.keys(currentArticle.score_detail).length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <BarChart3 className="h-4 w-4 text-accent" />
                Разбор скоринга
              </CardTitle>
              <Badge className={cn('tabular-nums', scoreColor(currentArticle.score))}>
                Итог: {scorePercent} / 100
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="rounded-lg border border-border/60 bg-muted/30 p-2.5">
                <p className="text-muted-foreground">AI-оценка (55%)</p>
                <p className="mt-0.5 text-sm font-semibold tabular-nums">
                  {currentArticle.score_detail.aiScore ?? '—'}
                </p>
              </div>
              <div className="rounded-lg border border-border/60 bg-muted/30 p-2.5">
                <p className="text-muted-foreground">
                  Теги (20%) · {currentArticle.score_detail.keywordMatches ?? 0}/{currentArticle.score_detail.keywordTotal ?? 0}
                </p>
                <p className="mt-0.5 text-sm font-semibold tabular-nums">
                  {currentArticle.score_detail.keywordScore ?? '—'}
                </p>
              </div>
              <div className="rounded-lg border border-border/60 bg-muted/30 p-2.5">
                <p className="text-muted-foreground">Свежесть (15%)</p>
                <p className="mt-0.5 text-sm font-semibold tabular-nums">
                  {currentArticle.score_detail.freshnessScore ?? '—'}
                </p>
              </div>
              <div className="rounded-lg border border-border/60 bg-muted/30 p-2.5">
                <p className="text-muted-foreground">Доверие (10%)</p>
                <p className="mt-0.5 text-sm font-semibold tabular-nums">
                  {currentArticle.score_detail.sourceTrustScore ?? '—'}
                </p>
              </div>
            </div>

            {currentArticle.score_detail.aiScores && !currentArticle.score_detail.aiFallbackUsed && !currentArticle.score_detail.aiSkippedReason && (
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {[
                  ['Релевантность', currentArticle.score_detail.aiScores.relevance],
                  ['Новизна', currentArticle.score_detail.aiScores.novelty],
                  ['Вирусность', currentArticle.score_detail.aiScores.hype],
                  ['Польза', currentArticle.score_detail.aiScores.practical],
                  ['РФ-контекст', currentArticle.score_detail.aiScores.local],
                ].map(([label, val]) => (
                  <span key={String(label)} className="rounded-full border border-border/70 bg-card px-2.5 py-0.5 text-muted-foreground">
                    {label}: <strong className="text-foreground tabular-nums">{val ?? '—'}</strong>
                  </span>
                ))}
              </div>
            )}

            {Array.isArray(currentArticle.score_detail.matchedKeywords) && currentArticle.score_detail.matchedKeywords.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground mr-1">
                  <Tag className="h-3.5 w-3.5" />
                  Совпавшие теги:
                </span>
                {currentArticle.score_detail.matchedKeywords.map((kw) => (
                  <Badge key={kw} variant="outline" className="bg-accent-light/70 border-accent/25 text-accent text-[11px]">
                    {kw}
                  </Badge>
                ))}
              </div>
            )}

            {Array.isArray(currentArticle.score_detail.triggeredChips) && currentArticle.score_detail.triggeredChips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground mr-1">
                  <Filter className="h-3.5 w-3.5" />
                  Сработавшие чипы:
                </span>
                {currentArticle.score_detail.triggeredChips.map((chip) => (
                  <Badge
                    key={chip.key}
                    variant="outline"
                    className={cn(
                      'text-[11px]',
                      chip.scoreModifier < 0
                        ? 'border-danger/30 bg-danger-light text-danger'
                        : chip.scoreModifier > 0
                          ? 'border-emerald-500/30 bg-emerald-50 text-emerald-700'
                          : 'border-border bg-muted text-muted-foreground'
                    )}
                  >
                    {chip.label} {chip.scoreModifier !== 0 ? `${chip.scoreModifier > 0 ? '+' : ''}${Number(chip.scoreModifier.toFixed(1))}` : ''}
                  </Badge>
                ))}
              </div>
            )}

            {(currentArticle.relevance_reason || currentArticle.score_detail.relevanceCap !== undefined || currentArticle.score_detail.aiFallbackUsed) && (
              <div className="space-y-1 rounded-lg bg-muted/40 p-2.5 text-xs text-muted-foreground">
                {currentArticle.relevance_reason && <p>{currentArticle.relevance_reason}</p>}
                {currentArticle.score_detail.relevanceCap !== undefined && (
                  <p>Применён потолок релевантности: максимум {currentArticle.score_detail.relevanceCap} баллов.</p>
                )}
                {currentArticle.score_detail.aiFallbackUsed && (
                  <p className="flex items-center gap-1.5 text-amber-700">
                    <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
                    AI-скоринг завершился с резервным значением 50 ({currentArticle.score_detail.aiFallbackReason || 'ошибка модели'}).
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {deepSearchResult && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Search className="h-4 w-4 text-purple-500" />
                DeepSearch
              </CardTitle>
              <Badge
                variant={
                  deepSearchResult.status === 'completed'
                    ? 'success'
                    : deepSearchResult.status === 'failed'
                      ? 'danger'
                      : 'warning'
                }
              >
                {deepSearchResult.status === 'completed'
                  ? 'Готово'
                  : deepSearchResult.status === 'failed'
                    ? 'Ошибка'
                    : 'В работе'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent>
            {deepSearchResult.status === 'completed' && deepSearchResult.report_text ? (
              <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                {deepSearchResult.report_text}
              </div>
            ) : deepSearchResult.status === 'failed' ? (
              <p className="text-sm text-danger">
                {deepSearchResult.error || 'DeepSearch завершился с ошибкой.'}
              </p>
            ) : (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                DeepSearch анализирует статью. Отчёт появится здесь автоматически.
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
