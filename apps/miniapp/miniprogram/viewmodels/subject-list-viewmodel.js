const announcementReads = require('../repositories/announcement-reads.js');
const { announcementItems } = require('./announcements-viewmodel.js');
const { preparePracticeRoute, routeQuery } = require('../repositories/practice-launch.js');
const practiceRepository = require('../repositories/practice-repository.js');
const { summarizeAnswers, summarizeOverallProgress } = require('../utils/practice-progress.js');
const { buildHomeContent } = require('../utils/home-content.js');
const { formatStudyDuration } = require('../utils/study-time.js');
const { defaultPreset, routeForPreset, feedbackLabel } = require('../utils/practice-presets.js');
const { formatTimer } = require('../models/practice-view-data.js');
const { buildExamCountdown, selectHomeExam } = require('../utils/exam-countdown.js');
const questionSearch = require('../utils/question-search.js');
const MODE_LABELS = { order: '顺序练习', practice: '随机练习', test: '模拟考试', view: '背题' };

function practiceDetail(session, loggedIn) {
    const mode = MODE_LABELS[session.config && session.config.mode];
    const modeText = [!loggedIn && '本机试答', mode].filter(Boolean).join(' · ') || '正式练习';
    const { currentIndex, durationSeconds } = session;
    const elapsedText = loggedIn && Number.isFinite(durationSeconds) && durationSeconds > 0
        ? '已用 ' + formatTimer(durationSeconds) : '';
    // 指示条标记上次停留的位置。跨设备摘要缺少题号时，仅展示已知的总数。
    const questionCount = Number.isInteger(session.questionCount) && session.questionCount > 0 ? session.questionCount : 0;
    const currentNumber = Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < questionCount ? currentIndex + 1 : 0;
    const positionText = currentNumber ? `第 ${currentNumber} / ${questionCount} 题` : questionCount ? `共 ${questionCount} 题` : '';
    return {
        modeText, elapsedText, questionCount, currentNumber,
        positionPercent: currentNumber ? Number((currentNumber * 100 / questionCount).toFixed(2)) : null,
        metaText: [modeText, positionText, elapsedText].filter(Boolean).join(' · ')
    };
}

function presetDetail(preferences) {
    const route = routeForPreset(defaultPreset(preferences));
    const mode = MODE_LABELS[route.mode];
    if (route.mode === 'view') return mode + ' · 直接查看答案';
    if (route.mode === 'test') return mode + (Number(route.duration) ? ' · ' + route.duration + ' 分钟' : ' · 不限时');
    return mode + ' · ' + feedbackLabel(route);
}

const STUDY_ENTRIES = [
    {
        key: 'recent',
        label: '练习记录',
        description: '回看作答'
    },
    {
        key: 'mock',
        label: '模拟考试',
        description: '限时 45 分钟'
    },
    {
        key: 'wrong',
        label: '我的错题',
        description: '查漏补缺'
    },
    {
        key: 'favorite',
        label: '我的收藏',
        description: '随时回顾'
    }
];
function getInitialSubjectListViewData() {
    return {
        overall: null,
        lastPractice: null,
        recentSubjects: [],
        recentColumns: [[], []],
        recentPickerValue: [0, 0],
        recentSelectedSubjectId: '',
        recentSelectedBankId: '',
        recentSelectedName: '',
        recentHasHistory: false,
        recentLoaded: false,
        recentLoading: true,
        recentError: '',
        newPracticeLoading: false,
        home: {},
        // 倒计时卡：未设置考试时 configured=false，卡片变成「去设置」引导
        exam: buildExamCountdown(null),
        // 四宫格上显示的计数 / 状态徽标
        entries: STUDY_ENTRIES.map((item) => Object.assign({}, item, { badge: '', disabled: false })),
        announcements: [],
        unreadAnnouncementCount: 0,
        selectedAnnouncement: null,
        hasAnnouncements: false,
        hasUnreadAnnouncements: false,
        announcementSheetVisible: false,
        // 题目搜索
        searchVisible: false,
        searchInputValue: '',
        searchKind: '',
        searchKinds: [{ value: '', label: '全部', selected: true }, { value: 'SUBJECT', label: '科目' }, { value: 'BANK', label: '题库' }, { value: 'CHAPTER', label: '章节' }, { value: 'QUESTION', label: '题目' }],
        searchKeyword: '',
        searchResults: [],
        searchLoading: false,
        searchSearched: false,
        searchResultCount: 0,
        searchHasMore: false,
        // 搜索面板空态文案：题库总数用于「在全部 N 道题里查」
        searchTotalText: '',
        routeLoadingVisible: false,
        routeLoadingTitle: '正在打开',
        routeLoadingDescription: ''
    };
}
class SubjectListViewModel {
    constructor(options) {
        const normalizedOptions = options || {};
        this.repository = normalizedOptions.repository || practiceRepository;
        this.storage = normalizedOptions.storage || null;
        this.searchPage = 0;
        this.searchResults = [];
        this.searchKind = '';
        this.searchText = '';
    }
    refreshRemote(options) {
        this.homeRefreshError = '';
        return this.repository.refreshRemote(this.storage, 'home', options).then(results => {
            const failed = Array.isArray(results) && results.find(item => item.status === 'rejected');
            this.homeRefreshError = failed ? failed.reason.message || '部分内容读取失败' : '';
            return { data: this.projectRemote() };
        }).catch(error => { this.homeRefreshError = error.message; return { data: this.projectRemote() }; });
    }
    projectRemote() {
        const data = this.load().data;
        const result = {};
        ['overall', 'home', 'exam', 'entries', 'unreadAnnouncementCount', 'hasAnnouncements', 'hasUnreadAnnouncements', 'lastPractice', 'searchTotalText'].forEach(key => { result[key] = data[key]; });
        if (this.repository.getRemoteResourceState) {
            const overview = this.repository.getRemoteResourceState('overview');
            result.overviewLoading = overview.status === 'loading' && !overview.data;
            result.overviewError = overview.error;
            result.homeRefreshError = this.homeRefreshError || '';
        }
        return result;
    }
    static getInitialData() {
        const data = getInitialSubjectListViewData();
        Object.assign(data.home, buildHomeContent({}));
        return data;
    }
    load() {
        const subjects = this.repository.getSubjectSummaries();
        const progress = this.repository.getProgress(this.storage);
        const overallStats = summarizeOverallProgress(progress, subjects);
        const overview = this.repository.getRemoteOverview(this.storage);
        if (overview) {
            const objectiveAnswered = overview.objectiveAnsweredCount;
            const accuracy = objectiveAnswered ? Math.round(overview.objectiveCorrectCount / objectiveAnswered * 100) : null;
            Object.assign(overallStats, { answered: overview.answerAttemptCount, correct: overview.objectiveCorrectCount, total: overview.totalCount,
                isCumulative: true, answeredText: `累计 ${overview.answerAttemptCount} 题次`, hasProgress: overview.answerAttemptCount > 0,
                accuracy,
                accuracyText: accuracy === null ? '—' : `${accuracy}%`,
                progressPercent: overview.totalCount ? Math.min(100, Math.round(overview.distinctQuestionCount / overview.totalCount * 100)) : 0 });
        }
        const wrongSummary = this.getWrongBookSummary();
        const studyTime = this.getStudyTime();
        const preferences = this.getPreferences();
        // 首页文案与统计口径共用同一份 summary，
        // 避免出现「横幅说还有 3 道错题、卡片写 5 道」这类前后不一致
        const summary = {
            answered: overallStats.answered,
            total: overallStats.total,
            accuracyText: overallStats.accuracyText,
            progressPercent: overallStats.progressPercent,
            coverageKnown: !overview,
            pendingWrong: wrongSummary.pending,
            masteredWrong: wrongSummary.mastered,
            studySeconds: studyTime.totalSeconds,
            studySessionCount: studyTime.sessionCount
        };
        const lastPractice = this.buildLastPractice(progress);
        const announcements = announcementItems(this.storage, this.repository);
        return {
            data: Object.assign(getInitialSubjectListViewData(), {
                overall: Object.assign({}, overallStats, {
                    subjectCount: overview ? overview.subjectCount : subjects.length,
                    bankCount: overview ? overview.bankCount : subjects.reduce((total, subject) => total + (subject.bankCount || 0), 0)
                }),
                home: Object.assign({}, buildHomeContent(summary), {
                    presetDetail: presetDetail(preferences),
                    wrongCount: wrongSummary.total,
                    studyTimeText: formatStudyDuration(studyTime.totalSeconds)
                }),
                exam: selectHomeExam(preferences.examCountdowns),
                entries: this.buildEntries(overview),
                announcements,
                ...this.announcementCounts(announcements),
                hasAnnouncements: this.repository.getRemoteAnnouncementTotal ? this.repository.getRemoteAnnouncementTotal(this.storage) > 0 : announcements.length > 0,
                searchTotalText: overallStats.total > 0 ? `在全部 ${overallStats.total} 道题里查题干与选项` : '输入关键词搜索已发布的题目',
                lastPractice
            })
        };
    }
    /** 读偏好失败时退回默认值：首页是 tabBar 主页面，不能因为一个字段崩掉 */
    getPreferences() {
        try {
            return this.repository.getPreferences(this.storage) || {};
        }
        catch (error) {
            return {};
        }
    }
    buildEntries(overview) {
        const stats = overview || {};
        const badges = {
            recent: stats.practiceCount > 0 ? `已练 ${stats.practiceCount} 次` : '',
            wrong: stats.wrongBookCount > 0 ? `共 ${stats.wrongBookCount} 题` : '',
            favorite: stats.favoriteCount > 0 ? `共 ${stats.favoriteCount} 题` : ''
        };
        return STUDY_ENTRIES.map(item => ({ ...item, badge: badges[item.key] || '' }));
    }
    /** 错题本汇总；仓储未提供对应方法时退化为空，保证首页仍能渲染 */
    getWrongBookSummary() {
        const summary = this.repository.getRemoteOverview(this.storage) || {};
        const total = summary.wrongBookCount || 0;
        const mastered = summary.masteredCount || 0;
        return { total, mastered, pending: Math.max(0, total - mastered) };
    }
    getStudyTime() {
        if (!this.repository.getStudyTime) {
            return { totalSeconds: 0, sessionCount: 0, updatedAt: 0 };
        }
        return this.repository.getStudyTime(this.storage);
    }
    /**
     * 找出「继续练习」的入口。
     *
     * 优先用未完成的 PracticeSession：它才是真正的"半场练习"，
     * 能接着原来的题序和答案往下做。没有未完成会话时，
     * 才退回"最近做过哪个题库"（只有进度统计，进入即新开一轮）。
     */
    buildLastPractice(progress) {
        const resumed = this.buildResumablePractice();
        if (resumed) {
            return resumed;
        }
        return this.buildLatestProgressPractice(progress);
    }
    buildResumablePractice() {
        const recent = this.repository.getResumableSession(this.storage);
        if (recent) {
            const config = recent.config || {};
            const meta = this.repository.getScopeMeta(config.bankId);
            const title = config.title || (meta && meta.title) || '进行中的练习';
            const subjectName = meta && meta.description;
            const loggedIn = this.repository.getAuth(this.storage).loggedIn;
            return {
                resumed: true,
                scopeKey: config.bankId || '',
                title,
                description: subjectName && subjectName !== title ? subjectName : '',
                ...practiceDetail(recent, loggedIn),
                url: `/page/practice/index?sessionId=${encodeURIComponent(recent.sessionId)}`
            };
        }
        return null;
    }
    /** 没有未完成会话时的兜底：最近做过哪个题库 */
    buildLatestProgressPractice(progress) {
        const scopeKeys = Object.keys(progress || {});
        if (!scopeKeys.length) {
            return null;
        }
        const latestScopeKey = scopeKeys.reduce((latest, scopeKey) => {
            if (!latest) {
                return scopeKey;
            }
            const currentUpdatedAt = (progress[scopeKey] && progress[scopeKey].updatedAt) || 0;
            const latestUpdatedAt = (progress[latest] && progress[latest].updatedAt) || 0;
            return currentUpdatedAt > latestUpdatedAt ? scopeKey : latest;
        }, '');
        const meta = this.repository.getScopeMeta(latestScopeKey);
        if (!meta) {
            return null;
        }
        const entry = progress[latestScopeKey] || { answers: {}, total: 0 };
        const stats = summarizeAnswers(entry.answers, entry.total);
        return Object.assign({}, meta, {
            stats,
            metaText: `已做 ${stats.answered} 题 · 正确率 ${stats.accuracyText}`
        });
    }
    openPractice(url, title) {
        if (!url) {
            return null;
        }
        return {
            command: {
                type: 'openRouteWithLoading',
                payload: {
                    url,
                    title: '正在开始练习',
                    description: title || ''
                }
            }
        };
    }
    async loadRecentChoices(options) {
        const identity = this.repository.getAuth(this.storage);
        await this.repository.refreshRemote(this.storage, 'recent', options);
        const sameIdentity = () => {
            const current = this.repository.getAuth(this.storage);
            return current.userId === identity.userId && current.token === identity.token && current.loggedIn === identity.loggedIn;
        };
        if (!sameIdentity()) return null;
        const records = this.repository.getRemoteRecent(this.storage).filter(item => item.questionBankId && item.id && ['IN_PROGRESS', 'SUBMITTED'].includes(item.status));
        const bankIds = [...new Set(records.map(item => item.questionBankId))];
        const missing = bankIds.filter(id => { const meta = this.repository.getScopeMeta(id); return !meta || !meta.bankId; });
        const loaded = await Promise.allSettled(missing.map(id => this.repository.loadRemoteBank(this.storage, id)));
        if (!sameIdentity()) return null;
        const failure = loaded.find(result => result.status === 'rejected' && (!result.reason || result.reason.statusCode !== 404));
        if (failure) throw failure.reason || new Error('题库读取失败，请重试');
        const subjectIds = [...new Set(bankIds.map(id => this.repository.getScopeMeta(id)).filter(meta => meta && meta.bankId && !meta.description).map(meta => meta.subjectId))];
        await Promise.all(subjectIds.map(id => this.repository.loadRemoteSubject(this.storage, id)));
        if (!sameIdentity()) return null;
        const subjects = [];
        bankIds.forEach(id => {
            const meta = this.repository.getScopeMeta(id);
            if (!meta || !meta.bankId || !meta.subjectId || !meta.description) return;
            let subject = subjects.find(item => item.id === meta.subjectId);
            if (!subject) { subject = { id: meta.subjectId, name: meta.description, banks: [] }; subjects.push(subject); }
            subject.banks.push({ id: meta.bankId, name: meta.title });
        });
        return { subjects, hasHistory: records.length > 0 };
    }
    async openNewPractice(choice) {
        if (!choice) return this.openBank();
        try {
            const result = await preparePracticeRoute(this.storage, this.repository, { questionBankId: choice.id, selectionKind: 'NORMAL', collectionChip: 'all' });
            return this.openPractice('/page/practice/index?' + routeQuery(result.route), choice.name);
        } catch (error) { return { command: { type: 'toast', title: error.message } }; }
    }
    /** 学习数据卡右上角「详情」→ 统计 tab */
    openStats() {
        return {
            command: {
                type: 'switchTab',
                url: '/page/stats/index'
            }
        };
    }
    /** 「去刷题」→ 题库 tab。不带 subjectId，保留题库页当前选中的科目 */
    openBank() {
        return {
            command: {
                type: 'switchTab',
                url: '/page/bank-detail/index'
            }
        };
    }
    /** 「待复习错题」格 → 错题本 */
    openWrongBook() {
        return this.openPersonalPage('/page/wrong-book/index?tab=wrong');
    }
    openPersonalPage(url) {
        return {
            command: {
                type: 'openRouteWithLoading',
                payload: {
                    url: this.repository.getAuth(this.storage).loggedIn ? url : '/page/login/index'
                }
            }
        };
    }
    // ---------- 四宫格 ----------
    /** 四宫格分发：只在 ViewModel 里决定去向，页面只按 key 调一次 */
    openEntry(key) {
        if (key === 'wrong') {
            return this.openWrongBook();
        }
        if (key === 'favorite') {
            return this.openPersonalPage('/page/wrong-book/index?tab=favorite');
        }
        if (key === 'recent') {
            return this.openRecent();
        }
        if (key === 'mock') {
            return this.openMock();
        }
        return null;
    }
    /** 最近练习同时提供续答和历史成绩入口。 */
    openRecent() {
        return this.openPersonalPage('/page/practice-records/index');
    }

    openMock() {
        return { command: { type: 'switchTab', url: '/page/bank-detail/index', target: { intent: 'test' } } };
    }
    // ---------- 公告 ----------
    announcementCounts(items) {
        const known = this.repository.getRemoteAnnouncementIndex ? this.repository.getRemoteAnnouncementIndex(this.storage) : [];
        const versions = new Map(known.map(item => [item.id, item]));
        items.forEach(item => versions.set(item.id, item));
        const count = Array.from(versions.values()).filter(announcementReads.unreadFilter(this.storage)).length;
        return { hasUnreadAnnouncements: count > 0, unreadAnnouncementCount: count };
    }
    markAnnouncementRead(item) {
        if (!item || !(item.body || item.summary) || !announcementReads.markRead(this.storage, item)) return null;
        return { data: this.announcementCounts(this.repository.getRemoteAnnouncements(this.storage)) };
    }
    openAnnouncement() {
        const items = announcementItems(this.storage, this.repository);
        const pending = announcementReads.unacknowledgedFilter(this.storage);
        const selectedAnnouncement = items.find(item => pending(item) && (item.body || item.summary));
        return selectedAnnouncement ? { data: { announcementSheetVisible: true, selectedAnnouncement } } : null;
    }
    acknowledgeAnnouncement(item) {
        if (!announcementReads.acknowledge(this.storage, item)) {
            return { command: { type: 'toast', title: '确认未保存，请重试' } };
        }
        return { data: { ...this.closeAnnouncement().data, ...this.announcementCounts(this.repository.getRemoteAnnouncements(this.storage)) } };
    }
    openAnnouncementList() {
        return this.openPersonalPage('/page/announcements/index');
    }
    closeAnnouncement() {
        return { data: { announcementSheetVisible: false, selectedAnnouncement: null } };
    }
    // ---------- 题目搜索 ----------
    openSearch() {
        return {
            data: {
                searchVisible: true
            }
        };
    }
    closeSearch() {
        this.searchKind = '';
        this.searchText = '';
        this.searchRequestRevision = (this.searchRequestRevision || 0) + 1;
        return {
            data: {
                searchVisible: false,
                searchKind: '',
                searchKinds: getInitialSubjectListViewData().searchKinds,
                searchHasMore: false,
                searchLoading: false,
                searchKeyword: '',
                searchResults: [],
                searchSearched: false,
                searchResultCount: 0
            }
        };
    }
    /** 按关键词分页搜索，并忽略已过期请求。 */
    searchQuestions(keyword, kind = this.searchKind) {
        this.searchKind = kind.split(',').every(value => ['', 'SUBJECT', 'BANK', 'CHAPTER', 'QUESTION'].includes(value)) ? kind : '';
        const text = questionSearch.normalizeKeyword(keyword);
        return this.searchRemote(text, 1);
    }
    searchRemote(text, page) {
        const revision = (this.searchRequestRevision || 0) + 1;
        this.searchRequestRevision = revision;
        if (!text) {
            this.searchText = '';
            this.searchResults = [];
            this.searchPage = 0;
            return { data: { searchKeyword: '', searchResults: [], searchLoading: false, searchSearched: false, searchResultCount: 0, searchHasMore: false } };
        }
        if (page === 1) {
            this.searchText = text;
            this.searchResults = [];
        }
        return this.repository.searchRemoteQuestions(this.storage, text, page, this.searchKind).then((result) => {
            if (text !== this.searchText || revision !== this.searchRequestRevision)
                return null;
            this.searchResults = page === 1 ? result.items : this.searchResults.concat(result.items);
            this.searchPage = page;
            const hasMore = result.hasMore === undefined ? this.searchResults.length < result.total : result.hasMore;
            return { data: { searchKeyword: text, searchResults: this.searchResults, searchLoading: false, searchSearched: true, searchResultCount: hasMore ? result.total : this.searchResults.length, searchHasMore: hasMore } };
        });
    }
    loadMoreSearch() { return this.searchRemote(this.searchText, this.searchPage + 1); }
    openSearchResult(questionId) {
        if (!questionId) {
            return null;
        }
        return {
            command: {
                type: 'openRouteWithLoading',
                payload: {
                    url: `/page/question-detail/index?id=${encodeURIComponent(questionId)}`,
                    title: '正在打开题目',
                    description: '读取题目与解析'
                }
            }
        };
    }
    /** 登录后管理考试倒计时。 */
    openExamSettings() {
        return this.openPersonalPage('/page/exam-countdown/index');
    }
    getShareMessage() {
        return {
            title: '题小搭题库',
            path: '/page/subject-list/index'
        };
    }
}
module.exports = {
    STUDY_ENTRIES,
    SubjectListViewModel
};
