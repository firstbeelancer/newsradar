import { Button } from '@shared/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@shared/ui/select';
import type { Agent, Source, ChipFilter } from '@shared/api/client';
import { Bookmark, Eye, Filter, Tag } from 'lucide-react';
import { cn } from '@shared/lib/utils';

export interface FeedFiltersState {
  agentId: string;
  sourceId: string;
  minScore: string;
  chip: string;
  onlyMatchedTags: boolean;
  includeFiltered: boolean;
  favoritesOnly: boolean;
}

interface FeedFiltersProps {
  agents: Agent[];
  sources: Source[];
  filters: FeedFiltersState;
  onChange: (filters: FeedFiltersState | ((prev: FeedFiltersState) => FeedFiltersState)) => void;
}

const ALL_AGENTS_VALUE = '__all_agents__';
const ALL_SOURCES_VALUE = '__all_sources__';
const ALL_SCORES_VALUE = '__all_scores__';

export function FeedFilters({ agents, sources, filters, onChange }: FeedFiltersProps) {
  const agentScopedSources = filters.agentId ? sources.filter((source) => source.agent_id === filters.agentId) : sources;
  const visibleSources = filters.agentId && agentScopedSources.length > 0 ? agentScopedSources : sources;
  const selectedAgent = agents.find((agent) => agent.id === filters.agentId);
  const isStrictAgent = selectedAgent?.config?.tagFilterMode === 'strict';
  const activeChipFilters: ChipFilter[] = (selectedAgent?.chipFilters ?? []).filter((cf) => cf.isActive !== false);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={filters.agentId || ALL_AGENTS_VALUE}
          onValueChange={(value) => {
            onChange((prev) => ({
              ...prev,
              agentId: value === ALL_AGENTS_VALUE ? '' : value,
              sourceId: '',
              chip: '',
              includeFiltered: false,
            }));
          }}
        >
          <SelectTrigger className="w-[180px] h-8 text-xs">
            <SelectValue placeholder="Все агенты" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_AGENTS_VALUE}>Все агенты</SelectItem>
            {agents.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {agent.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={filters.sourceId || ALL_SOURCES_VALUE}
          onValueChange={(value) => {
            onChange((prev) => ({ ...prev, sourceId: value === ALL_SOURCES_VALUE ? '' : value }));
          }}
        >
          <SelectTrigger className="w-[190px] h-8 text-xs">
            <SelectValue placeholder="Все источники" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_SOURCES_VALUE}>Все источники</SelectItem>
            {visibleSources.map((source) => (
              <SelectItem key={source.id} value={source.id}>
                {source.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={filters.minScore || ALL_SCORES_VALUE}
          onValueChange={(value) => {
            onChange((prev) => ({ ...prev, minScore: value === ALL_SCORES_VALUE ? '' : value }));
          }}
        >
          <SelectTrigger className="w-[165px] h-8 text-xs">
            <SelectValue placeholder="Мин. скор" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_SCORES_VALUE}>Любой скор</SelectItem>
            <SelectItem value="40">Скор ≥ 40 (без оффтопа)</SelectItem>
            <SelectItem value="60">Скор ≥ 60 (хорошие)</SelectItem>
            <SelectItem value="75">Скор ≥ 75 (топ)</SelectItem>
          </SelectContent>
        </Select>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn(
            'h-8 text-xs gap-1.5',
            filters.onlyMatchedTags && 'border-accent bg-accent-light text-accent hover:bg-accent-light/80'
          )}
          onClick={() => onChange((prev) => ({ ...prev, onlyMatchedTags: !prev.onlyMatchedTags }))}
          title="Показать только новости, в которых совпал хотя бы один тег агента"
        >
          <Tag className="h-3.5 w-3.5" />
          Только по тегам
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn(
            'h-8 text-xs gap-1.5',
            filters.favoritesOnly && 'border-warning bg-warning-light text-warning hover:bg-warning-light/80'
          )}
          onClick={() => onChange((prev) => ({ ...prev, favoritesOnly: !prev.favoritesOnly }))}
        >
          <Bookmark className={cn('h-3.5 w-3.5', filters.favoritesOnly && 'fill-current')} />
          Избранное
        </Button>

        {isStrictAgent && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={cn(
              'h-8 text-xs gap-1.5',
              filters.includeFiltered && 'border-amber-400 bg-amber-50 text-amber-800'
            )}
            onClick={() => onChange((prev) => ({ ...prev, includeFiltered: !prev.includeFiltered }))}
            title="Агент в строгом режиме скрывает новости без совпадения тегов. Нажмите, чтобы увидеть их."
          >
            <Eye className="h-3.5 w-3.5" />
            {filters.includeFiltered ? 'Скрытые показаны' : 'Показать скрытые'}
          </Button>
        )}
      </div>

      {activeChipFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground mr-1">
            <Filter className="h-3 w-3" />
            Чипы:
          </span>
          <button
            type="button"
            onClick={() => onChange((prev) => ({ ...prev, chip: '' }))}
            className={cn(
              'rounded-full px-2.5 py-0.5 text-[11px] font-medium border transition-colors',
              !filters.chip
                ? 'border-accent bg-accent-light text-accent'
                : 'border-border/70 bg-card text-muted-foreground hover:text-foreground'
            )}
          >
            Все
          </button>
          {activeChipFilters.map((cf) => {
            const active = filters.chip === cf.key;
            const mod = Number(cf.scoreModifier ?? 0);
            return (
              <button
                key={cf.id || cf.key}
                type="button"
                onClick={() => onChange((prev) => ({ ...prev, chip: prev.chip === cf.key ? '' : cf.key }))}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium border transition-colors',
                  active
                    ? 'border-accent bg-accent-light text-accent shadow-xs'
                    : 'border-border/70 bg-card text-muted-foreground hover:border-accent/40 hover:text-foreground'
                )}
              >
                <span
                  className="h-2 w-2 rounded-full shrink-0"
                  style={{ backgroundColor: cf.color && cf.color !== 'default' ? cf.color : '#94a3b8' }}
                />
                <span>{cf.label}</span>
                {mod !== 0 && (
                  <span className={cn('text-[10px] tabular-nums', mod > 0 ? 'text-emerald-600' : 'text-rose-600')}>
                    {mod > 0 ? '+' : ''}{Number(mod.toFixed(1))}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
