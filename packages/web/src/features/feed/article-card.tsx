import { Link } from '@tanstack/react-router';
import type { CSSProperties } from 'react';
import { Card, CardContent } from '@shared/ui/card';
import { Badge } from '@shared/ui/badge';
import { Button } from '@shared/ui/button';
import { Checkbox } from '@shared/ui/checkbox';
import { Bookmark, ExternalLink, Calendar, Search, Sparkles, Clock, Languages, Loader2, TriangleAlert, Tag } from 'lucide-react';
import { cn, truncate, formatDateTime, cleanArticleText, stripEditorialTitlePrefix } from '@shared/lib/utils';
import type { Article } from '@shared/api/client';

interface ArticleCardProps {
  article: Article;
  onToggleFavorite: (id: string, isFavorite?: boolean) => void;
  isSelected?: boolean;
  onSelect?: (id: string) => void;
  selectable?: boolean;
  onDeepSearch?: (article: Article) => void;
  onGeneratePost?: (article: Article) => void;
  onRetranslate?: (article: Article) => void;
}

const scoreColor = (score: number): string => {
  // Brass is reserved for the genuinely strong hits so the eye can find them
  // instantly in a long feed; everything else stays quiet.
  if (score >= 75) return 'nr-score-high';
  if (score >= 50) return 'bg-accent-light text-accent ring-1 ring-inset ring-accent/12';
  return 'bg-muted text-ink-400 ring-1 ring-inset ring-hairline';
};

function formatScore(score: number): number {
  return Math.round(Math.max(0, Math.min(score, 100)));
}

const STALE_DAYS_THRESHOLD = 3;

function isArticleStale(publishedAt: string | null | undefined): boolean {
  if (!publishedAt) return false;
  const t = new Date(publishedAt).getTime();
  if (Number.isNaN(t)) return false;
  const ageDays = (Date.now() - t) / (1000 * 60 * 60 * 24);
  return ageDays > STALE_DAYS_THRESHOLD;
}

function isHexColor(value: string | null | undefined): value is string {
  return /^#[0-9a-f]{6}$/i.test(value ?? '');
}

export function getArticleAgentStyle(color: string | null | undefined): CSSProperties | undefined {
  if (!isHexColor(color)) return undefined;
  return {
    '--agent-color': color,
    '--agent-color-soft': `${color}1f`,
    '--agent-color-line': `${color}5c`,
    borderLeftColor: `${color}5c`,
  } as CSSProperties;
}

export function ArticleCard({
  article,
  onToggleFavorite,
  isSelected,
  onSelect,
  selectable,
  onDeepSearch,
  onGeneratePost,
  onRetranslate,
}: ArticleCardProps) {
  const scorePercent = formatScore(article.score);
  const displayTitle = stripEditorialTitlePrefix(article.title || '');
  const preview = cleanArticleText(article.ai_summary || article.description || article.content || article.original_description || '');
  const agentStyle = getArticleAgentStyle(article.agent_color);
  const isStale = isArticleStale(article.published_at);
  const scoreDetail = article.score_detail;
  const matchedKeywords = Array.isArray(scoreDetail?.matchedKeywords) ? scoreDetail.matchedKeywords : [];
  const keywordTotal = typeof scoreDetail?.keywordTotal === 'number' ? scoreDetail.keywordTotal : 0;
  const keywordMatches = typeof scoreDetail?.keywordMatches === 'number' ? scoreDetail.keywordMatches : matchedKeywords.length;
  const triggeredChips = Array.isArray(scoreDetail?.triggeredChips)
    ? scoreDetail.triggeredChips.filter((chip) => !(isStale && chip.key === 'outdated'))
    : [];
  const isOfftopic =
    article.status === 'scored' &&
    ((keywordTotal > 0 && keywordMatches === 0 && article.is_relevant === false) ||
      (typeof scoreDetail?.relevanceCap === 'number' && scoreDetail.relevanceCap <= 20));
  const needsTranslation = Boolean(article.needs_translation);
  // A finished-but-failed translation must not keep showing a spinner: the
  // worker has already given up, so nothing is going to change on its own.
  const translationFailed = !needsTranslation && Boolean(article.translation_error);
  const processingLabel = needsTranslation || article.status === 'fetched' || article.status === 'new'
    ? 'Перевод…'
    : article.status === 'translated'
      ? 'Саммари…'
      : article.status === 'analyzed'
        ? 'Скоринг…'
        : null;

  return (
    <Card
      className={cn(
        'nr-article overflow-hidden border-l-[3px] border-l-hairline',
        selectable && isSelected && 'ring-2 ring-accent/40 border-l-accent',
        isStale && 'opacity-75'
      )}
      style={agentStyle}
      onClick={() => selectable && onSelect?.(article.id)}
    >
      <CardContent className="p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          {selectable && (
            <Checkbox
              checked={Boolean(isSelected)}
              onCheckedChange={() => onSelect?.(article.id)}
              onClick={(event) => event.stopPropagation()}
              className="mt-1 shrink-0"
              aria-label="Выбрать новость для генерации"
            />
          )}
          <div className="min-w-0 flex-1 overflow-hidden">
            <div className="flex items-start gap-2">
              <Link
                to="/feed/article/$id"
                params={{ id: article.id }}
                className="flex-1 text-[15px] font-semibold leading-[1.35] tracking-[-0.011em] text-ink-900 transition-colors hover:text-accent line-clamp-2"
                onClick={(event) => selectable && event.preventDefault()}
              >
                {displayTitle}
              </Link>
              <Badge className={cn('shrink-0 rounded-md border-transparent px-1.5 py-0.5 text-[11px] font-bold tabular-nums', scoreColor(article.score))}>
                {scorePercent}
              </Badge>
            </div>

            {preview ? (
              <p className="mt-2 line-clamp-2 text-[12.5px] leading-relaxed text-ink-500">{truncate(preview, 180)}</p>
            ) : (
              <p className="mt-2 text-[12.5px] italic text-ink-300">Краткое превью пока не сформировано.</p>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-400">
              <span className="nr-chip">{article.source_name}</span>
              {article.url?.startsWith('https://news.google.com/') && (
                <Badge variant="outline">Google Новости · только заголовок</Badge>
              )}
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-medium tabular-nums text-ink-400">
                <Calendar className="h-3 w-3" />
                {formatDateTime(article.published_at)}
              </span>
              {isStale && (
                <Badge
                  variant="outline"
                  title="Новость старше 3 дней — чип-фильтр «Устаревшее» мог понизить скор"
                  className="gap-1 border-danger/20 bg-danger-light text-[10px] text-danger"
                >
                  <Clock className="h-3 w-3" />
                  Устаревшее
                </Badge>
              )}
              {translationFailed ? (
                <Badge
                  variant="outline"
                  title={`Перевод не удался: ${article.translation_error}. Повторить перевод ленты можно на главной.`}
                  className="gap-1 border-warning/25 bg-warning-light text-[10px] text-warning"
                >
                  <TriangleAlert className="h-3 w-3" />
                  Перевод не удался
                </Badge>
              ) : processingLabel ? (
                <Badge
                  variant="outline"
                  title={
                    needsTranslation
                      ? 'Агент ещё переводит материал на русский'
                      : 'Агент ещё обрабатывает материал (саммари / оценка)'
                  }
                  className="gap-1 border-accent/15 bg-accent-light text-[10px] text-accent"
                >
                  {needsTranslation || article.status === 'fetched' ? (
                    <Languages className="h-3 w-3" />
                  ) : (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  {processingLabel}
                </Badge>
              ) : null}
              {article.agent_name && (
                <Badge
                  variant="outline"
                  className={cn(
                    'gap-1.5 text-[10px]',
                    agentStyle && 'border-[var(--agent-color-line)] bg-[var(--agent-color-soft)] text-[var(--agent-color)]'
                  )}
                >
                  {agentStyle && <span className="h-1.5 w-1.5 rounded-full bg-[var(--agent-color)]" />}
                  {article.agent_name}
                </Badge>
              )}
              {triggeredChips.slice(0, 3).map((chip) => (
                <Badge
                  key={chip.key}
                  variant="outline"
                  title={chip.pattern ? `Чип-фильтр «${chip.label}» (${chip.pattern})` : `Чип-фильтр «${chip.label}»`}
                  className={cn(
                    'gap-1 text-[10px] font-medium',
                    chip.scoreModifier < 0
                      ? 'border-danger/25 bg-danger-light text-danger'
                      : chip.scoreModifier > 0
                        ? 'border-emerald-500/25 bg-emerald-50 text-emerald-700'
                        : 'border-border bg-muted text-ink-500'
                  )}
                >
                  <span>{chip.label}</span>
                  {chip.scoreModifier !== 0 && (
                    <span className="tabular-nums opacity-85">
                      {chip.scoreModifier > 0 ? '+' : ''}{Number(chip.scoreModifier.toFixed(1))}
                    </span>
                  )}
                </Badge>
              ))}
              {matchedKeywords.slice(0, 3).map((kw) => (
                <span
                  key={kw}
                  className="inline-flex items-center gap-0.5 rounded-full bg-accent/8 px-2 py-0.5 text-[10px] font-medium text-accent"
                >
                  <Tag className="h-2.5 w-2.5 opacity-75" />
                  {kw}
                </span>
              ))}
              {matchedKeywords.length > 3 && (
                <span className="text-[10px] font-medium text-ink-400">+{matchedKeywords.length - 3}</span>
              )}
              {isOfftopic && (
                <Badge
                  variant="outline"
                  title={article.relevance_reason || 'Не совпало ни одного тега агента — скор ограничен'}
                  className="border-border/80 bg-muted/70 text-[10px] text-ink-400"
                >
                  Вне тегов
                </Badge>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:w-auto sm:min-w-[164px]">
            <Button
              variant="outline"
              size="sm"
              onClick={(event) => {
                event.stopPropagation();
                onGeneratePost?.(article);
              }}
              title="Отправить в генерацию поста"
              className="w-full gap-1 rounded-lg border-accent/20 bg-accent-light text-accent hover:border-accent/35 hover:bg-accent-light"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span className="text-xs">Генерация</span>
            </Button>

            <div className="grid grid-cols-4 gap-1">
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={(event) => {
                  event.stopPropagation();
                  onRetranslate?.(article);
                }}
                title="Полный перевод статьи → История → Переводы"
                className="w-full"
              >
                <Languages className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={(event) => {
                  event.stopPropagation();
                  onDeepSearch?.(article);
                }}
                title="Запустить DeepSearch"
                className="w-full"
              >
                <Search className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleFavorite(article.id, article.is_favorite);
                }}
                className={cn('w-full', article.is_favorite && 'text-warning')}
                title={article.is_favorite ? 'Убрать из избранного' : 'Добавить в избранное'}
              >
                <Bookmark className={cn('h-4 w-4', article.is_favorite && 'fill-current')} />
              </Button>
              <a
                href={article.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => event.stopPropagation()}
                className="block"
              >
                <Button variant="ghost" size="icon-sm" className="w-full">
                  <ExternalLink className="h-4 w-4" />
                </Button>
              </a>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
