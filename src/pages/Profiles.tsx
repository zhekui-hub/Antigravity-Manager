/**
 * Author: zhekui
 * Purpose: Multi-instance Antigravity launcher UI with isolated profile cards,
 *          live quota & reset countdowns, read-only account pool dock, and refresh-token login.
 * Main components/functions:
 *   Profiles(): Root studio view managing clones, account pool filtering/dispatch, and modals.
 *   QuotaBucketsView(): Renders 5H/weekly model quota bars with live countdown and reset clock.
 *   NativeModal(): Accessible native <dialog> wrapper with light-dismiss fallback.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
    AlertCircle,
    ArrowUpRight,
    CheckCircle2,
    Clock,
    FolderOpen,
    KeyRound,
    Monitor,
    Pencil,
    Play,
    Plus,
    RefreshCw,
    Rocket,
    Search,
    ShieldCheck,
    SlidersHorizontal,
    Sparkles,
    Square,
    Trash2,
    Users,
    X,
} from 'lucide-react';
import { Claude, Gemini } from '@lobehub/icons';
import { open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';

type ColorKey = 'blue' | 'teal' | 'violet' | 'amber' | 'rose' | 'emerald';
type PoolFilter = 'all' | 'pro' | 'ready' | 'idle';
type PoolSort = 'recommended' | 'quota5h' | 'resetSoon';

type Profile = {
    name: string;
    label: string;
    color: string;
    is_default: boolean;
    pid: number | null;
    email: string | null;
    auth_slot: string | null;
    created_at: string | null;
};

type PoolQuotaBucket = {
    bucket_id: string;
    window: string;
    remaining_percent: number;
    reset_time: string | null;
    description: string | null;
};

type PoolQuotaGroup = {
    key: string;
    display_name: string;
    buckets: PoolQuotaBucket[];
};

type PoolAccount = {
    id: string;
    email: string;
    name: string | null;
    subscription_tier: string | null;
    avg_quota_percent: number | null;
    model_count: number;
    quota_groups: PoolQuotaGroup[];
    quota_last_updated: number | null;
    next_reset_time: string | null;
    oauth_channels: string[];
    probe_state: string | null;
    disabled: boolean;
    banned: boolean;
    is_forbidden: boolean;
    is_host_current: boolean;
    assigned_profiles: string[];
};

type ImportTokenResult = {
    name: string;
    email: string;
    auth_slot: string;
    pid: number | null;
    restarted: boolean;
};

type BatchAccountEntry = {
    email?: string;
    refresh_token: string;
};

const COLOR_STYLES: Record<
    ColorKey,
    {
        badge: string;
        topBar: string;
        ring: string;
        dot: string;
        swatch: string;
        label: string;
    }
> = {
    blue: {
        badge: 'from-blue-500 to-indigo-600',
        topBar: 'from-blue-500/80 via-indigo-500/70 to-transparent',
        ring: 'ring-blue-500/30',
        dot: 'bg-blue-500',
        swatch: 'bg-blue-500',
        label: '海蓝',
    },
    teal: {
        badge: 'from-teal-500 to-cyan-600',
        topBar: 'from-teal-500/80 via-cyan-500/70 to-transparent',
        ring: 'ring-teal-500/30',
        dot: 'bg-teal-500',
        swatch: 'bg-teal-500',
        label: '青碧',
    },
    violet: {
        badge: 'from-violet-500 to-purple-600',
        topBar: 'from-violet-500/80 via-purple-500/70 to-transparent',
        ring: 'ring-violet-500/30',
        dot: 'bg-violet-500',
        swatch: 'bg-violet-500',
        label: '紫罗兰',
    },
    amber: {
        badge: 'from-amber-500 to-orange-500',
        topBar: 'from-amber-500/80 via-orange-500/70 to-transparent',
        ring: 'ring-amber-500/30',
        dot: 'bg-amber-500',
        swatch: 'bg-amber-500',
        label: '琥珀',
    },
    rose: {
        badge: 'from-rose-500 to-pink-600',
        topBar: 'from-rose-500/80 via-pink-500/70 to-transparent',
        ring: 'ring-rose-500/30',
        dot: 'bg-rose-500',
        swatch: 'bg-rose-500',
        label: '玫瑰',
    },
    emerald: {
        badge: 'from-emerald-500 to-green-600',
        topBar: 'from-emerald-500/80 via-green-500/70 to-transparent',
        ring: 'ring-emerald-500/30',
        dot: 'bg-emerald-500',
        swatch: 'bg-emerald-500',
        label: '翡翠',
    },
};

const COLOR_KEYS: ColorKey[] = ['blue', 'teal', 'violet', 'amber', 'rose', 'emerald'];

function getColorStyle(color: string) {
    return COLOR_STYLES[(color as ColorKey) in COLOR_STYLES ? (color as ColorKey) : 'blue'];
}

function tierBadgeClass(tier: string | null) {
    if (tier === 'ULTRA') {
        return 'border border-purple-500/25 bg-purple-500/10 text-purple-700 dark:border-purple-400/30 dark:bg-purple-400/15 dark:text-purple-200';
    }
    if (tier === 'PRO') {
        return 'border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-200';
    }
    return 'border border-slate-500/20 bg-slate-500/10 text-slate-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300';
}

function pad2(n: number) {
    return String(n).padStart(2, '0');
}

function formatResetInfo(
    resetTime: string | null | undefined,
    remainingPercent: number,
    nowMs: number,
): {
    shortCountdown: string;
    clockTag: string;
    fullTitle: string;
    urgency: 'ready' | 'soon' | 'medium' | 'far' | 'idle';
} {
    if (!resetTime) {
        return {
            shortCountdown: remainingPercent >= 100 ? '满额' : '—',
            clockTag: '',
            fullTitle: remainingPercent >= 100 ? '当前窗口满额可用' : '暂无刷新时间',
            urgency: 'idle',
        };
    }

    const ms = Date.parse(resetTime);
    if (Number.isNaN(ms)) {
        return { shortCountdown: '—', clockTag: '', fullTitle: resetTime, urgency: 'idle' };
    }

    const target = new Date(ms);
    const now = new Date(nowMs);
    const diffMs = ms - nowMs;

    const fullLocal = `${target.getFullYear()}-${pad2(target.getMonth() + 1)}-${pad2(target.getDate())} ${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
    const hm = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;

    const sameDay =
        target.getFullYear() === now.getFullYear() &&
        target.getMonth() === now.getMonth() &&
        target.getDate() === now.getDate();
    const tomorrowDate = new Date(nowMs + 86_400_000);
    const isTomorrow =
        target.getFullYear() === tomorrowDate.getFullYear() &&
        target.getMonth() === tomorrowDate.getMonth() &&
        target.getDate() === tomorrowDate.getDate();

    const clockTag = sameDay
        ? hm
        : isTomorrow
          ? `明 ${hm}`
          : `${pad2(target.getMonth() + 1)}/${pad2(target.getDate())} ${hm}`;

    if (diffMs <= 0) {
        return {
            shortCountdown: '即将刷新',
            clockTag: hm,
            fullTitle: `预计刷新时间：${fullLocal}`,
            urgency: 'ready',
        };
    }

    const totalMins = Math.ceil(diffMs / 60_000);
    const totalHours = Math.floor(totalMins / 60);
    const mins = totalMins % 60;

    let shortCountdown: string;
    if (totalHours >= 24) {
        const days = Math.floor(totalHours / 24);
        const remH = totalHours % 24;
        shortCountdown = remH > 0 ? `${days}d ${remH}h` : `${days}d`;
    } else if (totalHours > 0) {
        shortCountdown = mins > 0 ? `${totalHours}h ${mins}m` : `${totalHours}h`;
    } else {
        shortCountdown = `${Math.max(1, mins)}m`;
    }

    const urgency =
        totalHours < 1 ? 'soon' : totalHours < 6 ? 'medium' : 'far';

    return {
        shortCountdown,
        clockTag,
        fullTitle: `刷新时间：${fullLocal}（剩余 ${shortCountdown}）`,
        urgency,
    };
}

function getQuotaTone(pct: number) {
    if (pct >= 60) {
        return {
            fill: 'bg-emerald-500',
            text: 'text-emerald-600 dark:text-emerald-400',
            bar: 'bg-emerald-500/85',
        };
    }
    if (pct >= 20) {
        return {
            fill: 'bg-amber-500',
            text: 'text-amber-600 dark:text-amber-400',
            bar: 'bg-amber-500/85',
        };
    }
    return {
        fill: 'bg-rose-500',
        text: 'text-rose-600 dark:text-rose-400',
        bar: 'bg-rose-500/85',
    };
}

function getCountdownTone(urgency: 'ready' | 'soon' | 'medium' | 'far' | 'idle') {
    switch (urgency) {
        case 'ready':
        case 'soon':
            return 'text-emerald-600 dark:text-emerald-400';
        case 'medium':
            return 'text-amber-600 dark:text-amber-400';
        case 'far':
            return 'text-slate-500 dark:text-slate-400';
        default:
            return 'text-slate-400 dark:text-slate-500';
    }
}

function getPrimary5hPercent(acc: PoolAccount): number {
    for (const g of acc.quota_groups) {
        if (g.key === 'gemini') {
            const b5 = g.buckets.find(b => b.window === '5h');
            if (b5) return b5.remaining_percent;
            if (g.buckets[0]) return g.buckets[0].remaining_percent;
        }
    }
    return acc.avg_quota_percent ?? 0;
}

function formatSyncAge(tsSec: number | null, nowMs: number): string {
    if (!tsSec) return '';
    const diffSec = Math.max(0, Math.floor(nowMs / 1000) - tsSec);
    if (diffSec < 60) return '刚刚更新';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    return `${Math.floor(diffSec / 3600)} 小时前`;
}

function GroupBrandIcon({ groupKey, size = 13 }: { groupKey: string; size?: number }) {
    if (groupKey === 'gemini' || groupKey === 'argon') {
        return <Gemini.Color size={size} className="shrink-0" aria-hidden="true" />;
    }
    if (groupKey === 'claude') {
        return <Claude.Color size={size} className="shrink-0" aria-hidden="true" />;
    }
    return <Sparkles size={size} className="shrink-0 text-indigo-500" aria-hidden="true" />;
}

function groupShortTitle(groupKey: string, displayName: string): string {
    if (groupKey === 'gemini') return 'Gemini';
    if (groupKey === 'argon') return 'G4 Neon';
    if (groupKey === 'claude') return 'Claude';
    return displayName;
}

function windowShortLabel(win: string): string {
    if (win === '5h') return '5H';
    if (win === 'weekly') return '周额';
    return win.toUpperCase();
}

function QuotaBucketsView({
    groups,
    nowMs,
    compact = false,
}: {
    groups: PoolQuotaGroup[];
    nowMs: number;
    compact?: boolean;
}) {
    const flatRows = useMemo(() => {
        const items: {
            id: string;
            groupKey: string;
            groupTitle: string;
            bucket: PoolQuotaBucket;
        }[] = [];
        for (const g of groups) {
            const title = groupShortTitle(g.key, g.display_name);
            for (const b of g.buckets) {
                items.push({
                    id: `${g.key}:${b.bucket_id}:${b.window}`,
                    groupKey: g.key,
                    groupTitle: title,
                    bucket: b,
                });
            }
        }
        return items;
    }, [groups]);

    if (flatRows.length === 0) {
        return (
            <div className="rounded-xl border border-dashed border-slate-200/80 px-3 py-2 text-[11px] text-slate-400 dark:border-white/10">
                暂无额度快照
            </div>
        );
    }

    if (compact) {
        return (
            <div className="grid grid-cols-2 gap-1.5">
                {flatRows.map(({ id, groupKey, groupTitle, bucket }) => {
                    const tone = getQuotaTone(bucket.remaining_percent);
                    const reset = formatResetInfo(bucket.reset_time, bucket.remaining_percent, nowMs);
                    return (
                        <div
                            key={id}
                            title={`${groupTitle} (${windowShortLabel(bucket.window)}) · 剩余 ${bucket.remaining_percent}% · ${reset.fullTitle}`}
                            className="relative overflow-hidden rounded-lg border border-black/[0.05] bg-slate-900/[0.025] px-2 py-1.5 dark:border-white/[0.06] dark:bg-white/[0.03]"
                        >
                            <div
                                className={`pointer-events-none absolute inset-y-0 left-0 opacity-[0.11] transition-all duration-500 dark:opacity-[0.16] ${tone.fill}`}
                                style={{ width: `${bucket.remaining_percent}%` }}
                            />
                            <div className="relative z-10 flex items-center justify-between gap-1 text-[11px] leading-none">
                                <span className="flex min-w-0 items-center gap-1 font-medium text-slate-700 dark:text-slate-200">
                                    <GroupBrandIcon groupKey={groupKey} size={11} />
                                    <span className="truncate">{groupTitle}</span>
                                    <span className="text-[10px] font-normal text-slate-400 dark:text-slate-500">
                                        {windowShortLabel(bucket.window)}
                                    </span>
                                </span>
                                <span className={`shrink-0 font-mono text-[11px] font-semibold tabular-nums ${tone.text}`}>
                                    {bucket.remaining_percent}%
                                </span>
                            </div>
                            <div className="relative z-10 mt-1 flex items-center justify-between gap-1 text-[10px] leading-none">
                                <span className={`inline-flex items-center gap-1 font-mono tabular-nums ${getCountdownTone(reset.urgency)}`}>
                                    <Clock size={9.5} className="shrink-0 opacity-80" aria-hidden="true" />
                                    <span>{reset.shortCountdown}</span>
                                </span>
                                {reset.clockTag && (
                                    <span
                                        className={`truncate font-mono text-[9.5px] tabular-nums ${
                                            bucket.remaining_percent < 100
                                                ? 'text-slate-500 dark:text-slate-400'
                                                : 'text-slate-400/80 dark:text-slate-500'
                                        }`}
                                    >
                                        {reset.clockTag}
                                    </span>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
        );
    }

    return (
        <div className="space-y-1.5">
            {flatRows.map(({ id, groupKey, groupTitle, bucket }) => {
                const tone = getQuotaTone(bucket.remaining_percent);
                const reset = formatResetInfo(bucket.reset_time, bucket.remaining_percent, nowMs);
                return (
                    <div
                        key={id}
                        title={`${groupTitle} (${windowShortLabel(bucket.window)}) · 剩余 ${bucket.remaining_percent}% · ${reset.fullTitle}`}
                        className="relative overflow-hidden rounded-xl border border-black/[0.05] bg-slate-900/[0.025] px-2.5 py-2 dark:border-white/[0.06] dark:bg-white/[0.03]"
                    >
                        <div
                            className={`pointer-events-none absolute inset-y-0 left-0 opacity-[0.10] transition-all duration-500 dark:opacity-[0.15] ${tone.fill}`}
                            style={{ width: `${bucket.remaining_percent}%` }}
                        />
                        <div className="relative z-10 flex items-center justify-between gap-2 text-xs">
                            <span className="flex min-w-0 items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
                                <GroupBrandIcon groupKey={groupKey} size={13} />
                                <span className="truncate">{groupTitle}</span>
                                <span className="rounded bg-black/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-white/[0.08] dark:text-slate-300">
                                    {windowShortLabel(bucket.window)}
                                </span>
                            </span>

                            <div className="flex shrink-0 items-center gap-2.5 font-mono tabular-nums">
                                <span className={`inline-flex items-center gap-1 text-[11px] ${getCountdownTone(reset.urgency)}`}>
                                    <Clock size={11} className="shrink-0 opacity-85" aria-hidden="true" />
                                    <span>{reset.shortCountdown}</span>
                                    {reset.clockTag && (
                                        <span className="text-[10px] text-slate-400 dark:text-slate-500">
                                            ({reset.clockTag})
                                        </span>
                                    )}
                                </span>
                                <span className={`min-w-[34px] text-right text-xs font-semibold ${tone.text}`}>
                                    {bucket.remaining_percent}%
                                </span>
                            </div>
                        </div>
                        <div className="relative z-10 mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.07]">
                            <div
                                className={`h-full rounded-full transition-all duration-500 ${tone.bar}`}
                                style={{ width: `${bucket.remaining_percent}%` }}
                            />
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

function parseBatchInput(raw: string): { entries: BatchAccountEntry[]; error: string } {
    const trimmed = raw.trim();
    if (!trimmed) return { entries: [], error: '' };
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed);
            const list = Array.isArray(parsed) ? parsed : [parsed];
            const entries: BatchAccountEntry[] = [];
            for (const item of list) {
                if (!item || typeof item !== 'object') continue;
                const rec = item as Record<string, unknown>;
                const rt =
                    typeof rec.refresh_token === 'string'
                        ? rec.refresh_token.trim()
                        : typeof rec.refreshToken === 'string'
                          ? rec.refreshToken.trim()
                          : '';
                if (!rt) continue;
                const email = typeof rec.email === 'string' ? rec.email.trim() : undefined;
                entries.push({ email, refresh_token: rt });
            }
            if (entries.length === 0) {
                return { entries: [], error: '未在 JSON 中找到有效的 refresh_token 字段' };
            }
            return { entries, error: '' };
        } catch {
            return { entries: [], error: 'JSON 格式无效，请粘贴包含 refresh_token 的 JSON 数组或对象' };
        }
    }

    const lines = trimmed
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
    const invalid = lines.some(line => line.length < 20 || /\s/.test(line));
    if (invalid) {
        return { entries: [], error: '请粘贴有效的刷新令牌（每行一个 1//...），或粘贴标准 JSON 数组' };
    }
    return {
        entries: lines.map(rt => ({ refresh_token: rt })),
        error: '',
    };
}

function NativeModal({
    openModal,
    onClose,
    title,
    subtitle,
    maxWidth = 'max-w-lg',
    children,
}: {
    openModal: boolean;
    onClose: () => void;
    title: string;
    subtitle?: string;
    maxWidth?: string;
    children: React.ReactNode;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const pressedOutsideRef = useRef(false);

    useEffect(() => {
        const dialog = ref.current;
        if (!dialog) return;
        if (openModal && !dialog.open) {
            dialog.showModal();
        } else if (!openModal && dialog.open) {
            dialog.close();
        }
    }, [openModal]);

    const isOutside = (e: React.PointerEvent<HTMLDialogElement>, dialog: HTMLDialogElement) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    return (
        <dialog
            ref={ref}
            aria-labelledby={titleId}
            {...({ closedby: 'any' } as Record<string, string>)}
            onClose={() => {
                if (ref.current) ref.current.returnValue = '';
                onClose();
            }}
            onPointerDown={e => {
                if (!('closedBy' in HTMLDialogElement.prototype) && ref.current) {
                    pressedOutsideRef.current = isOutside(e, ref.current);
                }
            }}
            onPointerUp={e => {
                if (
                    !('closedBy' in HTMLDialogElement.prototype) &&
                    ref.current &&
                    pressedOutsideRef.current &&
                    isOutside(e, ref.current)
                ) {
                    ref.current.close();
                }
                pressedOutsideRef.current = false;
            }}
            className={`profiles-modal m-auto w-[calc(100%-2rem)] ${maxWidth} rounded-[20px] border border-black/[0.08] bg-white p-0 text-slate-900 shadow-2xl dark:border-white/[0.1] dark:bg-[#141720] dark:text-slate-100`}
        >
            <div className="flex items-start justify-between gap-4 border-b border-black/[0.06] px-5 py-4 dark:border-white/[0.07]">
                <div className="min-w-0">
                    <h1 id={titleId} className="text-[15px] font-semibold tracking-tight">
                        {title}
                    </h1>
                    {subtitle && <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>}
                </div>
                <button
                    type="button"
                    aria-label="关闭弹窗"
                    onClick={() => ref.current?.close()}
                    className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                >
                    <X size={15} />
                </button>
            </div>
            <div className="p-5">{children}</div>
        </dialog>
    );
}

export default function Profiles() {
    const [profiles, setProfiles] = useState<Profile[]>([]);
    const [poolAccounts, setPoolAccounts] = useState<PoolAccount[]>([]);
    const [busy, setBusy] = useState('');
    const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
    const [readError, setReadError] = useState('');
    const [nowMs, setNowMs] = useState(() => Date.now());

    // Account pool filters & sorting
    const [poolQuery, setPoolQuery] = useState('');
    const [poolFilter, setPoolFilter] = useState<PoolFilter>('all');
    const [poolSort, setPoolSort] = useState<PoolSort>('recommended');
    const [dispatchAccountId, setDispatchAccountId] = useState<string | null>(null);

    // Modals
    const [assignTarget, setAssignTarget] = useState<Profile | null>(null);
    const [assignTab, setAssignTab] = useState<'pool' | 'token'>('pool');
    const [assignPoolSearch, setAssignPoolSearch] = useState('');
    const [assignTokenInput, setAssignTokenInput] = useState('');

    const [createOpen, setCreateOpen] = useState(false);
    const [createLabel, setCreateLabel] = useState('');
    const [createSlug, setCreateSlug] = useState('');
    const [createColor, setCreateColor] = useState<ColorKey>('violet');
    const [createAuthMode, setCreateAuthMode] = useState<'none' | 'pool' | 'token'>('pool');
    const [createPoolId, setCreatePoolId] = useState('');
    const [createToken, setCreateToken] = useState('');

    const [batchOpen, setBatchOpen] = useState(false);
    const [batchRaw, setBatchRaw] = useState('');
    const [batchTargetMap, setBatchTargetMap] = useState<Record<number, string>>({});

    const [editTarget, setEditTarget] = useState<Profile | null>(null);
    const [editLabel, setEditLabel] = useState('');
    const [editColor, setEditColor] = useState<ColorKey>('blue');

    const [deleteTarget, setDeleteTarget] = useState<Profile | null>(null);

    const sequence = useRef(0);

    // Sync macOS light/dark mode dynamically
    useEffect(() => {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const apply = (dark: boolean) => {
            document.documentElement.classList.toggle('dark', dark);
            document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
        };
        apply(mq.matches);
        const handler = (e: MediaQueryListEvent) => apply(e.matches);
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
    }, []);

    // Live ticking clock for countdown labels
    useEffect(() => {
        const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
        return () => window.clearInterval(id);
    }, []);

    const showSuccess = useCallback((text: string) => {
        setToast({ kind: 'success', text });
    }, []);

    const showError = useCallback((text: string) => {
        setToast({ kind: 'error', text });
    }, []);

    const refresh = useCallback(async () => {
        const request = ++sequence.current;
        try {
            const [profileRows, poolRows] = await Promise.all([
                invoke<Profile[]>('list_antigravity_profiles'),
                invoke<PoolAccount[]>('list_profile_pool_accounts').catch(() => [] as PoolAccount[]),
            ]);
            if (request === sequence.current) {
                setProfiles(profileRows);
                setPoolAccounts(poolRows);
                setNowMs(Date.now());
                setReadError('');
            }
        } catch (e) {
            if (request === sequence.current) {
                setReadError(String(e));
            }
        }
    }, []);

    useEffect(() => {
        void refresh();
        const timer = window.setInterval(() => {
            if (!document.hidden) void refresh();
        }, 5000);
        window.addEventListener('focus', refresh);
        return () => {
            ++sequence.current;
            window.clearInterval(timer);
            window.removeEventListener('focus', refresh);
        };
    }, [refresh]);

    const poolByEmail = useMemo(() => {
        const map = new Map<string, PoolAccount>();
        for (const acc of poolAccounts) {
            map.set(acc.email.toLowerCase(), acc);
        }
        return map;
    }, [poolAccounts]);

    const hostAccount = useMemo(
        () => poolAccounts.find(a => a.is_host_current) ?? null,
        [poolAccounts],
    );

    const latestPoolSync = useMemo(() => {
        let maxTs = 0;
        for (const acc of poolAccounts) {
            if (acc.quota_last_updated && acc.quota_last_updated > maxTs) {
                maxTs = acc.quota_last_updated;
            }
        }
        return maxTs > 0 ? maxTs : null;
    }, [poolAccounts]);

    const healthyPoolAccounts = useMemo(
        () => poolAccounts.filter(a => !a.banned && !a.disabled && !a.is_forbidden),
        [poolAccounts],
    );

    const filteredPool = useMemo(() => {
        const q = poolQuery.trim().toLowerCase();
        const rows = poolAccounts.filter(acc => {
            const unhealthy = acc.banned || acc.disabled || acc.is_forbidden;
            if (poolFilter === 'pro' && acc.subscription_tier !== 'PRO' && acc.subscription_tier !== 'ULTRA') {
                return false;
            }
            if (poolFilter === 'ready' && (unhealthy || getPrimary5hPercent(acc) < 20)) {
                return false;
            }
            if (poolFilter === 'idle' && (unhealthy || acc.is_host_current || acc.assigned_profiles.length > 0)) {
                return false;
            }
            if (!q) return true;
            return (
                acc.email.toLowerCase().includes(q) ||
                (acc.name?.toLowerCase().includes(q) ?? false) ||
                (acc.subscription_tier?.toLowerCase().includes(q) ?? false)
            );
        });

        const copy = [...rows];
        if (poolSort === 'quota5h') {
            copy.sort((a, b) => {
                const ua = a.banned || a.disabled || a.is_forbidden ? 1 : 0;
                const ub = b.banned || b.disabled || b.is_forbidden ? 1 : 0;
                if (ua !== ub) return ua - ub;
                return getPrimary5hPercent(b) - getPrimary5hPercent(a);
            });
        } else if (poolSort === 'resetSoon') {
            const ts = (x: PoolAccount) =>
                x.next_reset_time ? Date.parse(x.next_reset_time) || Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER;
            copy.sort((a, b) => ts(a) - ts(b));
        }
        return copy;
    }, [poolAccounts, poolFilter, poolQuery, poolSort]);

    const filteredAssignPool = useMemo(() => {
        const q = assignPoolSearch.trim().toLowerCase();
        return healthyPoolAccounts.filter(acc => {
            if (!q) return true;
            return (
                acc.email.toLowerCase().includes(q) ||
                (acc.name?.toLowerCase().includes(q) ?? false) ||
                (acc.subscription_tier?.toLowerCase().includes(q) ?? false)
            );
        });
    }, [healthyPoolAccounts, assignPoolSearch]);

    const batchParsed = useMemo(() => parseBatchInput(batchRaw), [batchRaw]);

    const runningCount = useMemo(() => profiles.filter(p => p.pid !== null).length, [profiles]);
    const stoppedProfiles = useMemo(() => profiles.filter(p => p.pid === null), [profiles]);
    const disabled = Boolean(busy || readError);

    const openCreateDialog = () => {
        setCreateLabel(`分身 ${profiles.length + 1}`);
        setCreateSlug('');
        setCreateColor(COLOR_KEYS[profiles.length % COLOR_KEYS.length]);
        setCreateAuthMode(healthyPoolAccounts.length > 0 ? 'pool' : 'token');
        const firstIdle =
            healthyPoolAccounts.find(a => !a.is_host_current && a.assigned_profiles.length === 0) ??
            healthyPoolAccounts[0];
        setCreatePoolId(firstIdle?.id ?? '');
        setCreateToken('');
        setCreateOpen(true);
    };

    const activateProfiles = async (targets: Profile[], chooseFolder = false) => {
        if (targets.length === 0) return;
        setBusy(targets.length > 1 ? 'launch-all' : `launch:${targets[0].name}`);
        setToast(null);
        try {
            const projectPath = chooseFolder
                ? await open({ directory: true, multiple: false, title: '选择启动时传入的项目目录' })
                : null;
            if (chooseFolder && !projectPath) return;
            for (const p of targets) {
                await invoke<number>('switch_antigravity_profile', { name: p.name, projectPath });
            }
            showSuccess(
                targets.length > 1
                    ? `已并行启动 ${targets.length} 个应用分身`
                    : `「${targets[0].label}」已${targets[0].pid ? '切至前台' : '启动'}`,
            );
        } catch (e) {
            showError(String(e));
        } finally {
            await refresh();
            setBusy('');
        }
    };

    const stopProfile = async (profile: Profile) => {
        setBusy(`stop:${profile.name}`);
        setToast(null);
        try {
            await invoke<boolean>('stop_antigravity_profile', { name: profile.name });
            showSuccess(`已停止「${profile.label}」窗口`);
        } catch (e) {
            showError(String(e));
        } finally {
            await refresh();
            setBusy('');
        }
    };

    const assignFromPool = async (profileName: string, account: PoolAccount) => {
        setBusy(`assign:${profileName}`);
        setToast(null);
        try {
            const res = await invoke<ImportTokenResult>('assign_pool_account_to_profile', {
                name: profileName,
                accountId: account.id,
                launchAfter: true,
            });
            showSuccess(
                `「${profileName}」已绑定 ${res.email}（${res.auth_slot}）并${res.restarted ? '自动重载' : '打开窗口'}`,
            );
            setAssignTarget(null);
            setDispatchAccountId(null);
        } catch (e) {
            showError(String(e));
        } finally {
            await refresh();
            setBusy('');
        }
    };

    const assignFromRefreshToken = async () => {
        if (!assignTarget || !assignTokenInput.trim()) return;
        const target = assignTarget;
        setBusy(`token:${target.name}`);
        setToast(null);
        try {
            const res = await invoke<ImportTokenResult>('import_profile_refresh_token', {
                name: target.name,
                refreshToken: assignTokenInput,
                launchAfter: true,
            });
            showSuccess(
                `「${target.label}」已快捷登录 ${res.email}（${res.auth_slot}）并${res.restarted ? '自动重载' : '打开窗口'}`,
            );
            setAssignTokenInput('');
            setAssignTarget(null);
        } catch (e) {
            showError(String(e));
        } finally {
            await refresh();
            setBusy('');
        }
    };

    const spawnFromPool = async (account: PoolAccount) => {
        setBusy(`spawn:${account.id}`);
        setToast(null);
        try {
            const res = await invoke<ImportTokenResult>('spawn_profile_from_pool_account', {
                accountId: account.id,
                label: account.name || account.email.split('@')[0],
                color: null,
            });
            showSuccess(`已一键新开分身「${res.name}」并登录 ${res.email}`);
            setDispatchAccountId(null);
        } catch (e) {
            showError(String(e));
        } finally {
            await refresh();
            setBusy('');
        }
    };

    const submitCreateProfile = async () => {
        const label = createLabel.trim();
        if (!label) return;
        setBusy('create');
        setToast(null);
        try {
            if (createAuthMode === 'pool' && createPoolId) {
                const res = await invoke<ImportTokenResult>('spawn_profile_from_pool_account', {
                    accountId: createPoolId,
                    label,
                    color: createColor,
                });
                showSuccess(`已新建分身「${label}」并登录 ${res.email}`);
            } else {
                const created = await invoke<Profile>('create_antigravity_profile', {
                    name: createSlug.trim() || null,
                    label,
                    color: createColor,
                });
                if (createAuthMode === 'token' && createToken.trim()) {
                    const res = await invoke<ImportTokenResult>('import_profile_refresh_token', {
                        name: created.name,
                        refreshToken: createToken,
                        launchAfter: true,
                    });
                    showSuccess(`已新建分身「${created.label}」并秒登 ${res.email}`);
                } else {
                    showSuccess(`已新建空白分身「${created.label}」`);
                }
            }
            setCreateOpen(false);
            setCreateLabel('');
            setCreateSlug('');
            setCreateToken('');
            setCreatePoolId('');
        } catch (e) {
            showError(String(e));
        } finally {
            await refresh();
            setBusy('');
        }
    };

    const submitBatchImport = async () => {
        if (batchParsed.entries.length === 0) return;
        setBusy('batch');
        setToast(null);
        try {
            let doneCount = 0;
            for (let i = 0; i < batchParsed.entries.length; i++) {
                const entry = batchParsed.entries[i];
                const defaultTarget = profiles[i]?.name ?? '__new__';
                const target = batchTargetMap[i] ?? defaultTarget;
                let profileName = target;
                if (target === '__new__') {
                    const hint = entry.email?.split('@')[0] || `clone-${profiles.length + i + 1}`;
                    const created = await invoke<Profile>('create_antigravity_profile', {
                        name: null,
                        label: hint,
                        color: COLOR_KEYS[(profiles.length + i) % COLOR_KEYS.length],
                    });
                    profileName = created.name;
                }
                await invoke<ImportTokenResult>('import_profile_refresh_token', {
                    name: profileName,
                    refreshToken: entry.refresh_token,
                    launchAfter: true,
                });
                doneCount += 1;
            }
            showSuccess(`批量导入完成：已为 ${doneCount} 个分身完成登录并打开窗口`);
            setBatchRaw('');
            setBatchTargetMap({});
            setBatchOpen(false);
        } catch (e) {
            showError(String(e));
        } finally {
            await refresh();
            setBusy('');
        }
    };

    const submitEditProfile = async () => {
        if (!editTarget || !editLabel.trim()) return;
        setBusy(`edit:${editTarget.name}`);
        setToast(null);
        try {
            await invoke<Profile>('update_antigravity_profile', {
                name: editTarget.name,
                label: editLabel.trim(),
                color: editColor,
            });
            showSuccess(`已更新分身「${editLabel.trim()}」`);
            setEditTarget(null);
        } catch (e) {
            showError(String(e));
        } finally {
            await refresh();
            setBusy('');
        }
    };

    const confirmDeleteProfile = async () => {
        if (!deleteTarget) return;
        const target = deleteTarget;
        setBusy(`delete:${target.name}`);
        setToast(null);
        try {
            await invoke('delete_antigravity_profile', { name: target.name });
            showSuccess(`已删除自定义分身「${target.label}」`);
            setDeleteTarget(null);
        } catch (e) {
            showError(String(e));
        } finally {
            await refresh();
            setBusy('');
        }
    };

    const hostGemini5h = useMemo(() => {
        const g = hostAccount?.quota_groups.find(x => x.key === 'gemini');
        return g?.buckets.find(b => b.window === '5h') ?? g?.buckets[0] ?? null;
    }, [hostAccount]);

    return (
        <div className="flex h-full flex-col bg-[#f3f4f7] text-slate-900 dark:bg-[#0a0c10] dark:text-slate-100">
            {/* Top Frosted Command Bar */}
            <header className="shrink-0 border-b border-black/[0.06] bg-white/80 px-5 py-3 backdrop-blur-xl dark:border-white/[0.07] dark:bg-[#11131a]/85">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                        <div className="relative h-9 w-9 shrink-0 overflow-hidden rounded-[11px] bg-gradient-to-br from-slate-900 to-slate-700 p-1 shadow-sm ring-1 ring-black/10 dark:from-slate-800 dark:to-slate-900 dark:ring-white/15">
                            <img src="/icon.png" alt="" className="h-full w-full rounded-[7px] object-cover" />
                        </div>
                        <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                                <h1 className="text-[15px] font-semibold tracking-tight">Antigravity 多开空间</h1>
                                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300">
                                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                    {runningCount} / {profiles.length} 分身运行中
                                </span>
                            </div>
                            {hostAccount ? (
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                                    <Monitor size={11} className="shrink-0 text-indigo-500" />
                                    <span className="truncate max-w-[200px]" title={hostAccount.email}>
                                        主实例：{hostAccount.email}
                                    </span>
                                    {hostGemini5h && (() => {
                                        const r = formatResetInfo(hostGemini5h.reset_time, hostGemini5h.remaining_percent, nowMs);
                                        return (
                                            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                                                <span>· G5H</span>
                                                <span className={`font-semibold ${getQuotaTone(hostGemini5h.remaining_percent).text}`}>
                                                    {hostGemini5h.remaining_percent}%
                                                </span>
                                                <span className={getCountdownTone(r.urgency)}>
                                                    ({r.shortCountdown}{r.clockTag ? ` · ${r.clockTag}` : ''})
                                                </span>
                                            </span>
                                        );
                                    })()}
                                </div>
                            ) : (
                                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                    独立应用分身并行隔离 · 账号池只读直连 · 刷新令牌秒登
                                </p>
                            )}
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            aria-label="刷新状态"
                            title="刷新分身状态与账号池额度"
                            disabled={Boolean(busy)}
                            onClick={() => void refresh()}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-black/[0.08] bg-white text-slate-600 transition hover:bg-slate-50 disabled:opacity-50 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08]"
                        >
                            <RefreshCw size={14} className={busy ? 'animate-spin' : ''} />
                        </button>
                        <button
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                                setBatchOpen(true);
                                setToast(null);
                            }}
                            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-black/[0.08] bg-white px-3 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]"
                        >
                            <KeyRound size={13} />
                            令牌导入
                        </button>
                        <button
                            type="button"
                            disabled={disabled || stoppedProfiles.length === 0}
                            onClick={() => void activateProfiles(stoppedProfiles)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-black/[0.08] bg-white px-3 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.08]"
                        >
                            <Play size={12} />
                            {busy === 'launch-all'
                                ? '启动中…'
                                : stoppedProfiles.length > 0
                                  ? `全部启动 (${stoppedProfiles.length})`
                                  : '全部运行中'}
                        </button>
                        <button
                            type="button"
                            disabled={disabled}
                            onClick={openCreateDialog}
                            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-medium text-white shadow-sm transition hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100"
                        >
                            <Plus size={14} />
                            新建分身
                        </button>
                    </div>
                </div>
            </header>

            {/* Feedback Banner */}
            {(readError || toast) && (
                <div className="shrink-0 px-5 pt-3">
                    <div
                        role={readError || toast?.kind === 'error' ? 'alert' : 'status'}
                        className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2 text-xs ${
                            readError || toast?.kind === 'error'
                                ? 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        }`}
                    >
                        <span className="flex items-center gap-2">
                            {readError || toast?.kind === 'error' ? (
                                <AlertCircle size={14} className="shrink-0" />
                            ) : (
                                <CheckCircle2 size={14} className="shrink-0" />
                            )}
                            <span>{readError || toast?.text}</span>
                        </span>
                        {!readError && (
                            <button
                                type="button"
                                aria-label="关闭提示"
                                onClick={() => setToast(null)}
                                className="rounded p-0.5 opacity-70 hover:opacity-100"
                            >
                                <X size={13} />
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* Main Split Studio: Left Multi-App Stage + Right Native Account Pool Inspector */}
            <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
                {/* Left Stage: App Clones */}
                <section aria-label="多开应用台" className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                    <div className="mb-3 flex items-center justify-between">
                        <div>
                            <h2 className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
                                多开分身 ({profiles.length})
                            </h2>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                每个分身拥有独立应用图标标识、HOME 与数据目录，与主实例互不顶号
                            </p>
                        </div>
                    </div>

                    <div className="grid gap-4 xl:grid-cols-2">
                        {profiles.map(profile => {
                            const style = getColorStyle(profile.color);
                            const running = profile.pid !== null;
                            const poolMatch = profile.email
                                ? poolByEmail.get(profile.email.toLowerCase())
                                : undefined;
                            const isBusyThis =
                                busy === `launch:${profile.name}` ||
                                busy === `stop:${profile.name}` ||
                                busy === `assign:${profile.name}` ||
                                busy === `token:${profile.name}`;

                            return (
                                <article
                                    key={profile.name}
                                    aria-label={profile.name}
                                    className={`group relative flex flex-col justify-between overflow-hidden rounded-[20px] bg-white p-4 transition-all duration-200 dark:bg-[#131620] ${
                                        running
                                            ? 'ring-1 ring-emerald-500/35 shadow-[0_2px_12px_-4px_rgba(16,185,129,0.18),0_10px_28px_-14px_rgba(15,23,42,0.12)] dark:shadow-[0_0_28px_-12px_rgba(16,185,129,0.3)]'
                                            : 'ring-1 ring-black/[0.06] shadow-[0_1px_2px_rgba(0,0,0,0.03),0_8px_20px_-14px_rgba(15,23,42,0.1)] hover:ring-black/[0.12] dark:ring-white/[0.07] dark:hover:ring-white/[0.14]'
                                    }`}
                                >
                                    {/* Subtle Top Accent Hairline */}
                                    <div
                                        className={`pointer-events-none absolute inset-x-0 top-0 h-[2.5px] bg-gradient-to-r ${
                                            running
                                                ? 'from-emerald-500 via-teal-400 to-transparent'
                                                : style.topBar
                                        }`}
                                    />

                                    <div>
                                        {/* App Clone Identity Row */}
                                        <div className="flex items-start justify-between gap-2.5">
                                            <div className="flex min-w-0 items-center gap-3">
                                                {/* Tactile macOS App Clone Squircle */}
                                                <div
                                                    className={`relative h-12 w-12 shrink-0 rounded-[14px] bg-gradient-to-br p-[2px] shadow-sm ${style.badge}`}
                                                >
                                                    <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-[12px] bg-white/95 dark:bg-[#171b26]">
                                                        <img
                                                            src="/icon.png"
                                                            alt=""
                                                            className="h-7 w-7 rounded-md object-cover opacity-95"
                                                        />
                                                        <span
                                                            className={`absolute bottom-0.5 right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-[5px] bg-gradient-to-br px-1 text-[9px] font-bold text-white shadow-xs ${style.badge}`}
                                                        >
                                                            {profile.label.slice(0, 1).toUpperCase()}
                                                        </span>
                                                    </div>
                                                    <span
                                                        className={`absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-white dark:border-[#131620] ${
                                                            running
                                                                ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.8)]'
                                                                : 'bg-slate-300 dark:bg-slate-600'
                                                        }`}
                                                    />
                                                </div>

                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-1.5">
                                                        <h3 className="truncate text-[14px] font-semibold tracking-tight">
                                                            {profile.label}
                                                        </h3>
                                                        <button
                                                            type="button"
                                                            aria-label={`编辑 ${profile.label}`}
                                                            disabled={disabled}
                                                            onClick={() => {
                                                                setEditTarget(profile);
                                                                setEditLabel(profile.label);
                                                                setEditColor(
                                                                    (COLOR_KEYS.includes(profile.color as ColorKey)
                                                                        ? profile.color
                                                                        : 'blue') as ColorKey,
                                                                );
                                                            }}
                                                            className="rounded-md p-1 text-slate-400 opacity-0 transition hover:bg-black/[0.05] hover:text-slate-700 group-hover:opacity-100 focus:opacity-100 dark:hover:bg-white/10 dark:hover:text-slate-200"
                                                        >
                                                            <Pencil size={11.5} />
                                                        </button>
                                                    </div>
                                                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] font-mono tabular-nums">
                                                        <span className="text-slate-400 dark:text-slate-500">
                                                            {profile.name}
                                                        </span>
                                                        <span className="text-slate-300 dark:text-slate-700">·</span>
                                                        <span
                                                            className={
                                                                running
                                                                    ? 'font-medium text-emerald-600 dark:text-emerald-400'
                                                                    : 'text-slate-400 dark:text-slate-500'
                                                            }
                                                        >
                                                            {running ? `运行中 · PID ${profile.pid}` : '未启动'}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Quiet Header Utility Controls */}
                                            <div className="flex shrink-0 items-center gap-1">
                                                {!running && (
                                                    <button
                                                        type="button"
                                                        title="指定项目目录启动"
                                                        aria-label={`${profile.label} 带目录启动`}
                                                        disabled={disabled}
                                                        onClick={() => void activateProfiles([profile], true)}
                                                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-black/[0.05] hover:text-slate-700 disabled:opacity-40 dark:hover:bg-white/10 dark:hover:text-slate-200"
                                                    >
                                                        <FolderOpen size={14} />
                                                    </button>
                                                )}
                                                {running && (
                                                    <button
                                                        type="button"
                                                        title="安全停止此分身"
                                                        aria-label={`停止 ${profile.label}`}
                                                        disabled={disabled}
                                                        onClick={() => void stopProfile(profile)}
                                                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-rose-500/80 transition hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-40 dark:text-rose-400"
                                                    >
                                                        <Square size={12} />
                                                    </button>
                                                )}
                                                {!running && !profile.is_default && (
                                                    <button
                                                        type="button"
                                                        title="删除此自定义分身"
                                                        aria-label={`删除 ${profile.label}`}
                                                        disabled={disabled}
                                                        onClick={() => setDeleteTarget(profile)}
                                                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-40 dark:hover:text-rose-400"
                                                    >
                                                        <Trash2 size={13.5} />
                                                    </button>
                                                )}
                                            </div>
                                        </div>

                                        {/* Bound Account + Live Quota & Reset Times */}
                                        <div className="mt-4">
                                            {profile.email ? (
                                                <div className="space-y-2.5">
                                                    <div className="flex items-center justify-between gap-2">
                                                        <div className="flex min-w-0 items-center gap-1.5">
                                                            <span
                                                                className="truncate text-xs font-medium text-slate-800 dark:text-slate-100"
                                                                title={profile.email}
                                                            >
                                                                {profile.email}
                                                            </span>
                                                            {poolMatch?.subscription_tier && (
                                                                <span
                                                                    className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tracking-wide ${tierBadgeClass(poolMatch.subscription_tier)}`}
                                                                >
                                                                    {poolMatch.subscription_tier}
                                                                </span>
                                                            )}
                                                        </div>
                                                        <button
                                                            type="button"
                                                            disabled={disabled}
                                                            onClick={() => {
                                                                setAssignTarget(profile);
                                                                setAssignTab('pool');
                                                                setAssignPoolSearch('');
                                                                setAssignTokenInput('');
                                                            }}
                                                            className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium text-slate-500 transition hover:bg-black/[0.05] hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                                                        >
                                                            换号
                                                        </button>
                                                    </div>

                                                    {poolMatch && poolMatch.quota_groups.length > 0 ? (
                                                        <QuotaBucketsView groups={poolMatch.quota_groups} nowMs={nowMs} />
                                                    ) : (
                                                        <div className="rounded-xl border border-black/[0.05] bg-slate-900/[0.025] px-3 py-2 text-[11px] text-slate-500 dark:border-white/[0.06] dark:bg-white/[0.03] dark:text-slate-400">
                                                            已通过独立刷新令牌登录 · 槽位 {profile.auth_slot || 'legacy'}
                                                        </div>
                                                    )}
                                                </div>
                                            ) : (
                                                <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 px-3.5 py-4 text-center dark:border-white/10 dark:bg-white/[0.02]">
                                                    <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                                                        尚未绑定登录账号
                                                    </p>
                                                    <p className="mt-0.5 text-[11px] text-slate-400">
                                                        从右侧账号池直接派发，或在此秒登刷新令牌
                                                    </p>
                                                    <div className="mt-3 flex items-center justify-center gap-2">
                                                        <button
                                                            type="button"
                                                            disabled={disabled}
                                                            onClick={() => {
                                                                setAssignTarget(profile);
                                                                setAssignTab('pool');
                                                                setAssignPoolSearch('');
                                                                setAssignTokenInput('');
                                                            }}
                                                            className="rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-white transition hover:bg-slate-800 dark:bg-white dark:text-slate-950"
                                                        >
                                                            从账号池选号
                                                        </button>
                                                        <button
                                                            type="button"
                                                            disabled={disabled}
                                                            onClick={() => {
                                                                setAssignTarget(profile);
                                                                setAssignTab('token');
                                                                setAssignPoolSearch('');
                                                                setAssignTokenInput('');
                                                            }}
                                                            className="rounded-lg border border-black/[0.08] bg-white px-3 py-1.5 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
                                                        >
                                                            粘贴令牌
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Clean Bottom Action Footer */}
                                    <div className="mt-4 flex items-center gap-2 pt-1">
                                        <button
                                            type="button"
                                            disabled={disabled}
                                            onClick={() => void activateProfiles([profile])}
                                            className={`inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-medium transition disabled:opacity-50 ${
                                                running
                                                    ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/20 hover:bg-emerald-700 dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400'
                                                    : 'bg-slate-900 text-white shadow-sm hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100'
                                            }`}
                                        >
                                            {isBusyThis ? (
                                                '处理中…'
                                            ) : running ? (
                                                <>
                                                    切换至前台
                                                    <ArrowUpRight size={14} />
                                                </>
                                            ) : (
                                                <>
                                                    <Play size={13} />
                                                    启动分身
                                                </>
                                            )}
                                        </button>
                                        <button
                                            type="button"
                                            disabled={disabled}
                                            onClick={() => {
                                                setAssignTarget(profile);
                                                setAssignTab('token');
                                                setAssignPoolSearch('');
                                                setAssignTokenInput('');
                                            }}
                                            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-black/[0.08] bg-slate-50/80 px-3 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/[0.09]"
                                        >
                                            <KeyRound size={13} />
                                            令牌秒登
                                        </button>
                                    </div>
                                </article>
                            );
                        })}

                        {/* Tactile New Clone Placeholder */}
                        <button
                            type="button"
                            disabled={disabled}
                            onClick={openCreateDialog}
                            className="flex min-h-[210px] flex-col items-center justify-center gap-2 rounded-[20px] border border-dashed border-slate-300/90 bg-white/40 p-6 text-slate-500 transition hover:border-slate-400 hover:bg-white/80 hover:text-slate-900 disabled:opacity-50 dark:border-white/15 dark:bg-white/[0.015] dark:text-slate-400 dark:hover:border-white/30 dark:hover:bg-white/[0.04] dark:hover:text-white"
                        >
                            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-black/[0.04] dark:bg-white/[0.06]">
                                <Plus size={20} />
                            </span>
                            <span className="text-xs font-semibold">新建应用分身</span>
                            <span className="text-[11px] opacity-75">支持从账号池直出或粘贴刷新令牌</span>
                        </button>
                    </div>
                </section>

                {/* Right Dock: Account Pool Inspector with Full Quota & Reset Timers */}
                <aside
                    aria-label="账号池调度台"
                    className="flex min-h-[380px] w-full shrink-0 flex-col border-t border-black/[0.06] bg-white/80 backdrop-blur-xl lg:w-[440px] lg:border-l lg:border-t-0 xl:w-[475px] dark:border-white/[0.07] dark:bg-[#101219]/90"
                >
                    {/* Dock Header */}
                    <div className="shrink-0 space-y-2.5 border-b border-black/[0.06] px-4 py-3.5 dark:border-white/[0.07]">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <h2 className="text-[13px] font-semibold">账号池</h2>
                                <span className="rounded-full bg-black/[0.05] px-2 py-0.5 text-[11px] font-mono font-medium text-slate-600 dark:bg-white/[0.08] dark:text-slate-300">
                                    {healthyPoolAccounts.length}/{poolAccounts.length}
                                </span>
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-slate-400">
                                {latestPoolSync && <span>{formatSyncAge(latestPoolSync, nowMs)}</span>}
                                <span
                                    className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300"
                                    title="仅只读读取 ~/.antigravity_tools，绝不修改原版配置或账号池"
                                >
                                    <ShieldCheck size={11} />
                                    只读
                                </span>
                            </div>
                        </div>

                        {/* Search */}
                        <div className="relative">
                            <Search
                                size={13.5}
                                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                            />
                            <input
                                type="search"
                                value={poolQuery}
                                onChange={e => setPoolQuery(e.target.value)}
                                placeholder="搜索邮箱、PRO、姓名…"
                                aria-label="搜索账号池"
                                className="h-8 w-full rounded-xl border border-black/[0.07] bg-slate-900/[0.03] pl-8 pr-3 text-xs outline-none transition focus:border-slate-400 focus:bg-white dark:border-white/[0.08] dark:bg-white/[0.04] dark:focus:border-white/25 dark:focus:bg-[#171b26]"
                            />
                        </div>

                        {/* Filter Pills + Sort */}
                        <div className="flex items-center justify-between gap-2">
                            <div className="inline-flex rounded-lg bg-slate-900/[0.04] p-0.5 text-[11px] dark:bg-white/[0.05]">
                                {(
                                    [
                                        ['all', '全部'],
                                        ['pro', 'PRO'],
                                        ['ready', '有余量'],
                                        ['idle', '空闲'],
                                    ] as const
                                ).map(([key, label]) => (
                                    <button
                                        key={key}
                                        type="button"
                                        onClick={() => setPoolFilter(key)}
                                        className={`rounded-md px-2 py-1 font-medium transition ${
                                            poolFilter === key
                                                ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                                                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                                        }`}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>

                            <label className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                                <SlidersHorizontal size={11.5} className="shrink-0 opacity-70" />
                                <select
                                    aria-label="排序方式"
                                    value={poolSort}
                                    onChange={e => setPoolSort(e.target.value as PoolSort)}
                                    className="rounded-lg border border-black/[0.07] bg-transparent px-1.5 py-1 text-[11px] font-medium outline-none dark:border-white/[0.08]"
                                >
                                    <option value="recommended">推荐排序</option>
                                    <option value="quota5h">5H 余量高优先</option>
                                    <option value="resetSoon">最快刷新优先</option>
                                </select>
                            </label>
                        </div>
                    </div>

                    {/* Account Pool Scroll List */}
                    <div className="flex-1 space-y-2 overflow-y-auto p-3">
                        {filteredPool.length === 0 ? (
                            <div className="flex h-44 flex-col items-center justify-center text-center text-xs text-slate-400">
                                <Users size={22} className="mb-2 opacity-40" />
                                <p>{poolAccounts.length === 0 ? '未检测到本地账号池' : '当前筛选下暂无账号'}</p>
                            </div>
                        ) : (
                            filteredPool.map(acc => {
                                const unavailable = acc.banned || acc.disabled || acc.is_forbidden;
                                const isDispatchOpen = dispatchAccountId === acc.id;
                                const isSpawning = busy === `spawn:${acc.id}`;
                                return (
                                    <div
                                        key={acc.id}
                                        className={`rounded-2xl border p-3 transition ${
                                            unavailable
                                                ? 'border-black/[0.04] bg-slate-900/[0.015] opacity-55 dark:border-white/[0.04] dark:bg-white/[0.015]'
                                                : acc.is_host_current
                                                  ? 'border-indigo-500/25 bg-indigo-500/[0.03] dark:border-indigo-400/25 dark:bg-indigo-400/[0.05]'
                                                  : 'border-black/[0.06] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:border-black/[0.12] dark:border-white/[0.07] dark:bg-[#141822] dark:hover:border-white/[0.14]'
                                        }`}
                                    >
                                        {/* Row Header: Email + Tags + Quick Actions */}
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-1.5">
                                                    <span
                                                        className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100"
                                                        title={acc.email}
                                                    >
                                                        {acc.email}
                                                    </span>
                                                    {acc.subscription_tier && (
                                                        <span
                                                            className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${tierBadgeClass(acc.subscription_tier)}`}
                                                        >
                                                            {acc.subscription_tier}
                                                        </span>
                                                    )}
                                                </div>

                                                {(acc.is_host_current ||
                                                    acc.assigned_profiles.length > 0 ||
                                                    acc.banned) && (
                                                    <div className="mt-1 flex flex-wrap items-center gap-1">
                                                        {acc.is_host_current && (
                                                            <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300">
                                                                主实例使用中
                                                            </span>
                                                        )}
                                                        {acc.assigned_profiles.map(pName => (
                                                            <span
                                                                key={pName}
                                                                className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300"
                                                            >
                                                                已绑 · {pName}
                                                            </span>
                                                        ))}
                                                        {acc.banned && (
                                                            <span className="rounded bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 dark:bg-rose-400/15 dark:text-rose-300">
                                                                已封禁
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                            </div>

                                            {!unavailable && (
                                                <div className="flex shrink-0 items-center gap-1">
                                                    <button
                                                        type="button"
                                                        title="用此账号直接新建独立分身并登录"
                                                        disabled={disabled}
                                                        onClick={() => void spawnFromPool(acc)}
                                                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-slate-900 px-2.5 text-[11px] font-medium text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100"
                                                    >
                                                        <Rocket size={11} />
                                                        {isSpawning ? '创建中' : '新开'}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        title="派发登录到已有分身"
                                                        disabled={disabled || profiles.length === 0}
                                                        onClick={() =>
                                                            setDispatchAccountId(isDispatchOpen ? null : acc.id)
                                                        }
                                                        className={`inline-flex h-7 items-center rounded-lg border px-2 text-[11px] font-medium transition disabled:opacity-50 ${
                                                            isDispatchOpen
                                                                ? 'border-slate-900 bg-slate-900/5 text-slate-900 dark:border-white/40 dark:bg-white/10 dark:text-white'
                                                                : 'border-black/[0.08] bg-transparent text-slate-600 hover:bg-slate-900/[0.04] dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06]'
                                                        }`}
                                                    >
                                                        派发
                                                    </button>
                                                </div>
                                            )}
                                        </div>

                                        {/* Inline Quota & Reset Time Matrix */}
                                        {!unavailable && acc.quota_groups.length > 0 && (
                                            <div className="mt-2.5">
                                                <QuotaBucketsView
                                                    groups={acc.quota_groups}
                                                    nowMs={nowMs}
                                                    compact
                                                />
                                            </div>
                                        )}

                                        {/* Inline Clone Dispatch Selector */}
                                        {isDispatchOpen && !unavailable && (
                                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-xl bg-slate-900/[0.035] p-2 dark:bg-black/30">
                                                <span className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                                                    派发到：
                                                </span>
                                                {profiles.map(p => {
                                                    const st = getColorStyle(p.color);
                                                    return (
                                                        <button
                                                            key={p.name}
                                                            type="button"
                                                            disabled={disabled}
                                                            onClick={() => void assignFromPool(p.name, acc)}
                                                            className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:border-slate-400 hover:text-slate-950 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:border-white/30"
                                                        >
                                                            <span className={`h-2 w-2 rounded-full ${st.dot}`} />
                                                            {p.label}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        )}
                    </div>
                </aside>
            </div>

            {/* Modal 1: Assign Account / Refresh Token to a Clone */}
            <NativeModal
                openModal={assignTarget !== null}
                onClose={() => {
                    setAssignTarget(null);
                    setAssignTokenInput('');
                }}
                title={assignTarget ? `为「${assignTarget.label}」快捷登录` : '快捷登录'}
                subtitle={
                    assignTarget?.pid
                        ? '该分身正在运行，登录成功后会自动安全重载窗口'
                        : '验证并写入独立 0600 凭据后自动打开窗口'
                }
                maxWidth="max-w-xl"
            >
                <div className="space-y-4">
                    <div className="grid grid-cols-2 rounded-xl bg-slate-900/[0.04] p-1 text-xs font-medium dark:bg-black/30">
                        <button
                            type="button"
                            onClick={() => setAssignTab('pool')}
                            className={`rounded-lg py-1.5 transition ${
                                assignTab === 'pool'
                                    ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                                    : 'text-slate-500 dark:text-slate-400'
                            }`}
                        >
                            从账号池选择 ({healthyPoolAccounts.length})
                        </button>
                        <button
                            type="button"
                            onClick={() => setAssignTab('token')}
                            className={`rounded-lg py-1.5 transition ${
                                assignTab === 'token'
                                    ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                                    : 'text-slate-500 dark:text-slate-400'
                            }`}
                        >
                            粘贴刷新令牌
                        </button>
                    </div>

                    {assignTab === 'pool' ? (
                        <div className="space-y-3">
                            <div className="relative">
                                <Search
                                    size={14}
                                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                                />
                                <input
                                    type="search"
                                    autoFocus={assignTab === 'pool'}
                                    value={assignPoolSearch}
                                    onChange={e => setAssignPoolSearch(e.target.value)}
                                    placeholder="筛选账号邮箱或 PRO…"
                                    className="h-9 w-full rounded-xl border border-black/[0.08] bg-slate-50 pl-9 pr-3 text-xs outline-none focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-black/25"
                                />
                            </div>
                            <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                                {filteredAssignPool.map(acc => (
                                    <button
                                        key={acc.id}
                                        type="button"
                                        disabled={disabled || !assignTarget}
                                        onClick={() => assignTarget && void assignFromPool(assignTarget.name, acc)}
                                        className="w-full space-y-2 rounded-2xl border border-black/[0.07] bg-white p-3 text-left transition hover:border-slate-400 hover:bg-slate-50/70 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.03] dark:hover:border-white/25"
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex min-w-0 items-center gap-1.5">
                                                <span className="truncate text-xs font-semibold">{acc.email}</span>
                                                {acc.subscription_tier && (
                                                    <span
                                                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${tierBadgeClass(acc.subscription_tier)}`}
                                                    >
                                                        {acc.subscription_tier}
                                                    </span>
                                                )}
                                                {acc.is_host_current && (
                                                    <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] text-indigo-600 dark:text-indigo-300">
                                                        主实例
                                                    </span>
                                                )}
                                            </div>
                                            <span className="shrink-0 text-xs font-medium text-slate-700 dark:text-slate-200">
                                                登录此号 →
                                            </span>
                                        </div>
                                        {acc.quota_groups.length > 0 && (
                                            <QuotaBucketsView groups={acc.quota_groups} nowMs={nowMs} compact />
                                        )}
                                    </button>
                                ))}
                                {filteredAssignPool.length === 0 && (
                                    <p className="py-8 text-center text-xs text-slate-400">没有可用的账号池记录</p>
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <input
                                type="password"
                                autoFocus={assignTab === 'token'}
                                value={assignTokenInput}
                                onChange={e => setAssignTokenInput(e.target.value)}
                                onKeyDown={e => {
                                    if (e.key === 'Enter' && assignTokenInput.trim() && !disabled) {
                                        void assignFromRefreshToken();
                                    }
                                }}
                                placeholder="粘贴 1//... 刷新令牌，或单条 JSON 对象"
                                aria-label="刷新令牌"
                                className="h-10 w-full rounded-xl border border-black/[0.08] bg-slate-50 px-3 text-xs outline-none focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-black/25"
                            />
                            <p className="text-[11px] leading-5 text-slate-500 dark:text-slate-400">
                                令牌仅在本机内存中向 Google 官方接口兑换短期访问凭据，并自动匹配传统/统一 OAuth 槽位。
                            </p>
                            <div className="flex justify-end gap-2 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setAssignTarget(null)}
                                    className="h-9 rounded-xl border border-black/[0.08] px-4 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
                                >
                                    取消
                                </button>
                                <button
                                    type="button"
                                    disabled={disabled || !assignTokenInput.trim()}
                                    onClick={() => void assignFromRefreshToken()}
                                    className="h-9 rounded-xl bg-slate-900 px-4 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950"
                                >
                                    {busy.startsWith('token:')
                                        ? '正在验证登录…'
                                        : assignTarget?.pid
                                          ? '登录并重载窗口'
                                          : '登录并打开窗口'}
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </NativeModal>

            {/* Modal 2: Create New App Clone */}
            <NativeModal
                openModal={createOpen}
                onClose={() => setCreateOpen(false)}
                title="新建应用分身"
                subtitle="创建独立隔离的 Antigravity 分身实例，可选立即绑定账号并启动"
            >
                <div className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="space-y-1 text-xs">
                            <span className="font-medium text-slate-700 dark:text-slate-300">分身名称</span>
                            <input
                                type="text"
                                autoFocus
                                value={createLabel}
                                onChange={e => setCreateLabel(e.target.value)}
                                placeholder="例如：研发三号 / Code Review"
                                className="h-9 w-full rounded-xl border border-black/[0.08] bg-slate-50 px-3 text-xs outline-none focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-black/25"
                            />
                        </label>
                        <label className="space-y-1 text-xs">
                            <span className="font-medium text-slate-700 dark:text-slate-300">目录标识（可选）</span>
                            <input
                                type="text"
                                value={createSlug}
                                onChange={e => setCreateSlug(e.target.value)}
                                placeholder="留空自动生成，如 clone-3"
                                className="h-9 w-full rounded-xl border border-black/[0.08] bg-slate-50 px-3 font-mono text-xs outline-none focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-black/25"
                            />
                        </label>
                    </div>

                    <div className="space-y-1.5">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">图标主题色</span>
                        <div className="flex flex-wrap gap-2">
                            {COLOR_KEYS.map(ck => (
                                <button
                                    key={ck}
                                    type="button"
                                    onClick={() => setCreateColor(ck)}
                                    className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs transition ${
                                        createColor === ck
                                            ? 'border-slate-900 bg-slate-900/5 font-medium text-slate-900 dark:border-white/40 dark:bg-white/10 dark:text-white'
                                            : 'border-black/[0.08] text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5'
                                    }`}
                                >
                                    <span className={`h-2.5 w-2.5 rounded-full ${COLOR_STYLES[ck].swatch}`} />
                                    {COLOR_STYLES[ck].label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="space-y-2">
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">初始账号</span>
                        <div className="grid grid-cols-3 rounded-xl bg-slate-900/[0.04] p-1 text-xs font-medium dark:bg-black/30">
                            {(
                                [
                                    ['pool', '账号池选号'],
                                    ['token', '刷新令牌'],
                                    ['none', '先建空白'],
                                ] as const
                            ).map(([mode, text]) => (
                                <button
                                    key={mode}
                                    type="button"
                                    onClick={() => setCreateAuthMode(mode)}
                                    className={`rounded-lg py-1.5 transition ${
                                        createAuthMode === mode
                                            ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                                            : 'text-slate-500 dark:text-slate-400'
                                    }`}
                                >
                                    {text}
                                </button>
                            ))}
                        </div>

                        {createAuthMode === 'pool' && (
                            <select
                                value={createPoolId}
                                onChange={e => setCreatePoolId(e.target.value)}
                                aria-label="选择初始账号池账号"
                                className="h-9 w-full rounded-xl border border-black/[0.08] bg-slate-50 px-3 text-xs outline-none focus:border-slate-400 dark:border-white/10 dark:bg-black/25"
                            >
                                <option value="">请选择一个可用账号…</option>
                                {healthyPoolAccounts.map(acc => {
                                    const g5h = acc.quota_groups
                                        .find(g => g.key === 'gemini')
                                        ?.buckets.find(b => b.window === '5h');
                                    const reset = g5h
                                        ? formatResetInfo(g5h.reset_time, g5h.remaining_percent, nowMs)
                                        : null;
                                    return (
                                        <option key={acc.id} value={acc.id}>
                                            {acc.email} ({acc.subscription_tier || 'FREE'}
                                            {g5h ? ` · 5H ${g5h.remaining_percent}% · ${reset?.shortCountdown}` : ''}
                                            {acc.is_host_current ? ' · 主实例' : ''})
                                        </option>
                                    );
                                })}
                            </select>
                        )}

                        {createAuthMode === 'token' && (
                            <input
                                type="password"
                                value={createToken}
                                onChange={e => setCreateToken(e.target.value)}
                                placeholder="粘贴 1//... 刷新令牌或单条 JSON"
                                className="h-9 w-full rounded-xl border border-black/[0.08] bg-slate-50 px-3 text-xs outline-none focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-black/25"
                            />
                        )}
                    </div>

                    <div className="flex justify-end gap-2 pt-2">
                        <button
                            type="button"
                            onClick={() => setCreateOpen(false)}
                            className="h-9 rounded-xl border border-black/[0.08] px-4 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
                        >
                            取消
                        </button>
                        <button
                            type="button"
                            disabled={
                                disabled ||
                                !createLabel.trim() ||
                                (createAuthMode === 'pool' && !createPoolId) ||
                                (createAuthMode === 'token' && !createToken.trim())
                            }
                            onClick={() => void submitCreateProfile()}
                            className="h-9 rounded-xl bg-slate-900 px-4 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950"
                        >
                            {busy === 'create'
                                ? '正在创建…'
                                : createAuthMode === 'none'
                                  ? '创建空白分身'
                                  : '创建并一键登录'}
                        </button>
                    </div>
                </div>
            </NativeModal>

            {/* Modal 3: Batch Refresh Token Import */}
            <NativeModal
                openModal={batchOpen}
                onClose={() => setBatchOpen(false)}
                title="刷新令牌批量导入"
                subtitle="支持粘贴单条 1//...、多行令牌，或账号 JSON 数组，自动分配到已有分身或新开分身"
                maxWidth="max-w-xl"
            >
                <div className="space-y-3.5">
                    <textarea
                        rows={5}
                        autoFocus
                        value={batchRaw}
                        onChange={e => setBatchRaw(e.target.value)}
                        placeholder={
                            '[{"email": "user1@example.com", "refresh_token": "1//..."}, {"email": "user2@example.com", "refresh_token": "1//..."}]'
                        }
                        aria-label="刷新令牌或账号 JSON"
                        className="w-full rounded-xl border border-black/[0.08] bg-slate-50 p-3 font-mono text-xs outline-none focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-black/25"
                    />

                    {batchParsed.error && (
                        <p className="text-xs text-amber-600 dark:text-amber-400">{batchParsed.error}</p>
                    )}

                    {batchParsed.entries.length > 0 && (
                        <div className="max-h-52 space-y-2 overflow-y-auto rounded-xl border border-black/[0.06] bg-slate-50/80 p-3 dark:border-white/[0.07] dark:bg-black/25">
                            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                已识别 {batchParsed.entries.length} 条刷新令牌，请选择目标分身：
                            </p>
                            {batchParsed.entries.map((entry, idx) => {
                                const selected = batchTargetMap[idx] ?? profiles[idx]?.name ?? '__new__';
                                return (
                                    <div
                                        key={idx}
                                        className="flex items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 text-xs dark:bg-[#161922]"
                                    >
                                        <span className="truncate text-slate-700 dark:text-slate-200">
                                            #{idx + 1} · {entry.email || '（提交时自动识别邮箱）'}
                                        </span>
                                        <select
                                            value={selected}
                                            onChange={e =>
                                                setBatchTargetMap(prev => ({ ...prev, [idx]: e.target.value }))
                                            }
                                            aria-label={`第 ${idx + 1} 条令牌目标分身`}
                                            className="h-7 rounded-md border border-black/[0.08] bg-slate-50 px-2 text-xs dark:border-white/10 dark:bg-black/30"
                                        >
                                            {profiles.map(p => (
                                                <option key={p.name} value={p.name}>
                                                    {p.label} ({p.name})
                                                </option>
                                            ))}
                                            <option value="__new__">+ 自动新建分身</option>
                                        </select>
                                    </div>
                                );
                            })}
                        </div>
                    )}

                    <div className="flex justify-end gap-2 pt-1">
                        <button
                            type="button"
                            onClick={() => setBatchOpen(false)}
                            className="h-9 rounded-xl border border-black/[0.08] px-4 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
                        >
                            取消
                        </button>
                        <button
                            type="button"
                            disabled={disabled || batchParsed.entries.length === 0}
                            onClick={() => void submitBatchImport()}
                            className="h-9 rounded-xl bg-slate-900 px-4 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950"
                        >
                            {busy === 'batch'
                                ? '正在批量登录…'
                                : `一键登录 ${batchParsed.entries.length || ''} 个分身`}
                        </button>
                    </div>
                </div>
            </NativeModal>

            {/* Modal 4: Edit Clone Label & Color */}
            <NativeModal
                openModal={editTarget !== null}
                onClose={() => setEditTarget(null)}
                title={editTarget ? `自定义分身「${editTarget.name}」` : '自定义分身'}
                maxWidth="max-w-md"
            >
                <div className="space-y-4">
                    <label className="block space-y-1 text-xs">
                        <span className="font-medium text-slate-700 dark:text-slate-300">显示名称</span>
                        <input
                            type="text"
                            autoFocus
                            value={editLabel}
                            onChange={e => setEditLabel(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === 'Enter' && editLabel.trim() && !disabled) {
                                    void submitEditProfile();
                                }
                            }}
                            className="h-9 w-full rounded-xl border border-black/[0.08] bg-slate-50 px-3 text-xs outline-none focus:border-slate-400 focus:bg-white dark:border-white/10 dark:bg-black/25"
                        />
                    </label>
                    <div className="flex flex-wrap gap-2">
                        {COLOR_KEYS.map(ck => (
                            <button
                                key={ck}
                                type="button"
                                onClick={() => setEditColor(ck)}
                                className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs transition ${
                                    editColor === ck
                                        ? 'border-slate-900 bg-slate-900/5 font-medium text-slate-900 dark:border-white/40 dark:bg-white/10 dark:text-white'
                                        : 'border-black/[0.08] text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5'
                                }`}
                            >
                                <span className={`h-2.5 w-2.5 rounded-full ${COLOR_STYLES[ck].swatch}`} />
                                {COLOR_STYLES[ck].label}
                            </button>
                        ))}
                    </div>
                    <div className="flex justify-end gap-2">
                        <button
                            type="button"
                            onClick={() => setEditTarget(null)}
                            className="h-9 rounded-xl border border-black/[0.08] px-4 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
                        >
                            取消
                        </button>
                        <button
                            type="button"
                            disabled={disabled || !editLabel.trim()}
                            onClick={() => void submitEditProfile()}
                            className="h-9 rounded-xl bg-slate-900 px-4 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950"
                        >
                            保存
                        </button>
                    </div>
                </div>
            </NativeModal>

            {/* Modal 5: Confirm Delete Custom Clone */}
            <NativeModal
                openModal={deleteTarget !== null}
                onClose={() => setDeleteTarget(null)}
                title="删除自定义分身？"
                subtitle="仅删除该分身的独立目录，不会影响账号池或宿主机原版 Antigravity"
                maxWidth="max-w-sm"
            >
                <div className="space-y-4">
                    <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">
                        确定删除分身 <strong>{deleteTarget?.label}</strong>（<code>{deleteTarget?.name}</code>
                        ）及其隔离数据目录？此操作不可撤销。
                    </p>
                    <div className="flex justify-end gap-2">
                        <button
                            type="button"
                            autoFocus
                            onClick={() => setDeleteTarget(null)}
                            className="h-9 rounded-xl border border-black/[0.08] px-4 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/5"
                        >
                            取消
                        </button>
                        <button
                            type="button"
                            disabled={disabled}
                            onClick={() => void confirmDeleteProfile()}
                            className="h-9 rounded-xl bg-rose-600 px-4 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                            确认删除
                        </button>
                    </div>
                </div>
            </NativeModal>
        </div>
    );
}
