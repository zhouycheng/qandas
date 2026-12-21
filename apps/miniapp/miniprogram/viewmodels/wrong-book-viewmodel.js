const { wrongBookView, filters, sorts, favoriteFilters, favoriteSorts } = require('../models/wrong-book-presentation.js');
const { documentExcerpt } = require('../models/markdown-document.js');
const { preparePracticeRoute, routeQuery } = require('../repositories/practice-launch.js');
const practiceRepository = require('../repositories/practice-repository.js');
// 错题与收藏共用页面，列表、筛选及统计由服务端提供。
const TYPE_WRONG = 'wrong';
const TYPE_FAVORITE = 'favorite';
const PAGE_SIZE = 5;
const CHIPS = {
    wrong: [...filters, { key: 'subjective', text: '主观复习' }],
    favorite: favoriteFilters
};
const SORT_OPTIONS = { wrong: sorts, favorite: favoriteSorts };
function createNullStorage() {
    return {
        get() {
            return null;
        },
        set() { },
        remove() { },
        keys() {
            return [];
        }
    };
}
function formatMonthDay(timestamp, label) {
    const value = Number(timestamp) || 0;
    if (!value) {
        return '';
    }
    const date = new Date(value);
    return `${label} ${date.getMonth() + 1}月${date.getDate()}日`;
}
function getInitialWrongBookViewData() {
    return {
        // 页面身份：wrong = 错题本，favorite = 收藏本
        type: TYPE_WRONG,
        title: '错题本',
        subjectFilters: [{ id: 'all', name: '全部科目' }],
        subjectFilter: 'all',
        subjectFilterText: '全部科目',
        sortText: '错次优先',
        // 状态筛选 chips
        chips: [],
        activeChip: 'all',
        // 列表
        items: [],
        collectionLoading: true,
        picking: false,
        filteredCount: 0,
        collectionError: '',
        loadingMore: false,
        loadMoreError: '',
        hasMore: false,
        totalCount: 0,
        pageCount: 1,
        page: 1,
        // 底部
        footerText: '开始练习',
    };
}
class WrongBookViewModel {
    constructor(options) {
        const normalizedOptions = options || {};
        this.repository = normalizedOptions.repository || practiceRepository;
        this.storage = normalizedOptions.storage || createNullStorage();
        this.selected = new Set();
        this.tabFilters = {};
        this.state = {
            bankFilter: '', picking: false,
            type: TYPE_WRONG,
            subjectFilter: 'all',
            sort: 'urgent',
            activeChip: 'all',
            page: 1,
        };
    }
    readPreferences() {
        const preferences = this.repository.getPreferences && this.repository.getPreferences(this.storage);
        this.state.readingSize = preferences && preferences.fontSize || 'normal';
    }
    remoteOptions() {
        const filter = this.state.subjectFilter;
        return { kind: this.state.type === TYPE_FAVORITE ? 'FAVORITE' : 'WRONG', page: this.state.page,
            chip: this.state.activeChip, sort: this.state.activeChip === 'subjective' ? 'recent' : this.state.sort,
            questionBankId: this.state.bankFilter || undefined,
            subjectId: filter !== 'all' ? filter : undefined };
    }
    refreshRemote(options, append = false) {
        const scope = this.remoteOptions();
        this.requested = true;
        const pages = append ? [scope.page] : Array.from({ length: scope.page }, (_, index) => index + 1);
        return Promise.all(pages.map(page => this.repository.refreshRemote(this.storage, 'collection', { ...scope, ...options, page })))
            .then(() => this.refresh({})).catch(() => this.refresh({}));
    }
    loadMore() {
        if (this.morePromise) return this.morePromise;
        const view = this.buildViewData();
        if (!view.hasMore && !view.loadMoreError || view.collectionLoading) return null;
        if (!view.loadMoreError) this.state.page++;
        this.loadingMore = true;
        const pending = this.refreshRemote({}, true).then(() => {
            if (pending !== this.morePromise) return null;
            this.loadingMore = false;
            this.morePromise = null;
            return this.refresh({});
        });
        this.morePromise = pending;
        return pending;
    }
    resetRange(patch) {
        this.morePromise = null;
        this.loadingMore = false;
        this.requested = false;
        this.selected.clear();
        return this.refresh({ page: 1, picking: false, ...patch });
    }
    reload() {
        this.resetRange({});
        return this.refreshRemote({ force: true });
    }
    projectRemote() { return this.buildViewData(); }
    buildRemoteView() {
        const options = this.remoteOptions();
        const wrong = options.kind === 'WRONG';
        const resources = Array.from({ length: this.state.page }, (_, index) => this.repository.getRemoteCollection(this.storage, Object.assign({}, options, { page: index + 1 })));
        const summaryState = this.repository.getRemoteResourceState('collectionSummary', { kind: options.kind });
        const resource = resources[resources.length - 1];
        const first = resources[0];
        const page = first.data || resource.data || { items: [], total: 0 };
        const rows = Array.from(new Map(resources.flatMap(value => value.data && value.data.items || []).map(item => [item.questionId, item])).values());
        const summary = this.repository.getRemoteCollectionSummary(this.storage, options.kind) || { total: 0, facets: [] };
        const subjects = [{ id: 'all', name: '全部科目' }];
        const facets = summary.facets || [];
        const seenFilters = new Set();
        for (const facet of facets.concat(summary.subjectiveFacets || [])) {
            if (!seenFilters.has(facet.subjectId)) subjects.push({ id: facet.subjectId, name: facet.subjectName });
            seenFilters.add(facet.subjectId);
        }
        const types = { SINGLE_CHOICE: '单选题', MULTIPLE_CHOICE: '多选题', TRUE_FALSE: '判断题', FILL_BLANK: '填空题', SHORT_ANSWER: '简答题', MARKDOWN: 'Markdown 文档' };
        const items = rows.map(item => ({
            id: item.questionId, bankId: item.questionBankId, subjectId: item.subjectId,
            subjectName: item.subjectName, bankName: item.questionBankName, available: item.available,
            stem: item.type === 'MARKDOWN' ? documentExcerpt(item.stem) : item.stem,
            blankInputs: item.type === 'FILL_BLANK' ? [] : null, typeText: types[item.type],
            contentFormat: item.type === 'MARKDOWN' ? 'DOCUMENT' : item.contentFormat || 'PLAIN_TEXT',
            wrongCount: item.wrongCount || 0, practiced: !!item.practiced,
            dateText: formatMonthDay(Date.parse(item.lastPracticedAt || item.createdAt), wrong ? (item.lastPracticedAt ? '最近练习' : '收录于') : '收藏于')
        }));
        const data = {
            type: this.state.type, title: wrong ? '错题本' : '收藏本',
            subjectFilters: subjects, subjectFilter: this.state.subjectFilter,
            activeChip: this.state.activeChip, items, filteredCount: page.total,
            totalCount: options.chip === 'subjective' ? summary.subjectiveCount || 0 : summary.total,
            pageCount: Math.max(1, Math.ceil(page.total / PAGE_SIZE)), page: this.state.page,
            collectionLoading: !items.length && (first.status === 'loading' || first.status === 'idle' && !this.requested),
            collectionError: first.error || summaryState.error || '',
            loadingMore: !!this.loadingMore, loadMoreError: this.state.page > 1 ? resource.error || '' : '',
            hasMore: items.length < page.total
        };
        return Object.assign(data, wrongBookView(this.state, data, summary, options, this.selected));
    }
    static getInitialData() {
        return getInitialWrongBookViewData();
    }
    /** 只在首次进入时读参数；之后 onShow 走 refresh，避免把用户切到一半的筛选重置掉 */
    load(options) {
        const normalizedOptions = options || {};
        const rawType = normalizedOptions.type || normalizedOptions.tab;
        this.state.type = rawType === TYPE_FAVORITE ? TYPE_FAVORITE : TYPE_WRONG;
        this.tabFilters = {};
        this.state.subjectFilter = 'all';
        this.state.activeChip = 'all';
        this.state.page = 1;
        this.state.sort = this.state.type === TYPE_WRONG ? 'urgent' : 'recent';
        return this.resetRange({ bankFilter: '' });
    }
    refresh(patch) {
        this.state = Object.assign({}, this.state, patch || {});
        const data = this.buildViewData();
        return { data };
    }
    buildViewData() {
        return this.buildRemoteView();
    }
    // ---------- 交互 ----------
    setChip(key) {
        const keys = (CHIPS[this.state.type] || []).map((chip) => chip.key);
        if (keys.indexOf(key) === -1 || key === this.state.activeChip) {
            return null;
        }
        const { activeChip, subjectFilter, bankFilter } = this.state;
        if ((key === 'subjective') !== (activeChip === 'subjective')) {
            this.tabFilters[activeChip === 'subjective' ? 'subjective' : 'all'] = { activeChip, subjectFilter, bankFilter };
            return this.resetRange(this.tabFilters[key] || { activeChip: key, subjectFilter: 'all', bankFilter: '' });
        }
        return this.resetRange({ activeChip: key });
    }
    toggleSort() {
        const list = SORT_OPTIONS[this.state.type] || SORT_OPTIONS.wrong;
        const index = Math.max(list.findIndex((option) => option.key === this.state.sort), 0);
        const next = list[(index + 1) % list.length];
        return this.resetRange({ sort: next.key });
    }
    setSubject(subjectId, bankId) {
        return this.resetRange({ subjectFilter: subjectId || 'all', bankFilter: bankId || '' });
    }
    clearFilters() {
        return this.resetRange({ subjectFilter: 'all', bankFilter: '', activeChip: this.state.activeChip === 'subjective' ? 'subjective' : 'all' });
    }
    togglePicking() {
        this.selected.clear();
        return this.refresh({ picking: !this.state.picking });
    }
    clearPicks() {
        this.selected.clear();
        return this.refresh({});
    }
    toggleQuestion(id) {
        if (!this.state.picking) return null;
        const view = this.buildViewData();
        const item = view.items.find(row => row.id === id);
        if (!item || !item.available) return null;
        if (view.pickedSubject && view.pickedSubject !== item.subjectId) return this.withToast('请选择同一科目的题目');
        if (this.selected.has(id)) this.selected.delete(id);
        else if (this.selected.size < 1000) this.selected.add(id);
        else return this.withToast('一次最多选 1000 题');
        return this.refresh({});
    }
    // 弹窗打开时固定账号，确认后只对该账号提交一次。
    prepareClearWrongBook() {
        return this.state.type === TYPE_WRONG ? this.prepareCollectionChange() : null;
    }
    prepareClearFavorites() {
        return this.state.type === TYPE_FAVORITE ? this.prepareCollectionChange() : null;
    }
    prepareCollectionChange(questionId) {
        const favorite = this.state.type === TYPE_FAVORITE;
        if (this.state.picking || (questionId && !favorite)) return null;
        const { token } = this.repository.getAuth(this.storage);
        if (!token) return null;
        return async () => {
            if (questionId) {
                await this.repository.removeQuestionFavorite(this.storage, questionId, token);
            } else if (favorite) {
                await this.repository.clearFavorites(this.storage, token);
            } else {
                await this.repository.clearWrongBook(this.storage, token);
            }
            if (this.repository.getAuth(this.storage).token !== token) return null;
            if (!questionId) {
                this.tabFilters = {};
                this.resetRange({ activeChip: 'all', subjectFilter: 'all', bankFilter: '' });
            }
            await this.refreshRemote({ force: true });
            if (this.repository.getAuth(this.storage).token !== token) return null;
            if (questionId) this.state.page = Math.min(this.state.page, this.buildViewData().pageCount);
            return this.withToast(questionId ? '已取消收藏' : favorite ? '已清空收藏' : '已清空错题本');
        };
    }
    withToast(title) {
        const result = this.refresh({});
        result.command = { type: 'toast', title };
        return result;
    }
    // 同科目可跨题库。自由选题只提交勾选的 ID，整组练习由服务端在完整筛选范围取题。
    createPracticeCommand({ id, subjectId } = {}, retry = true) {
        const options = this.remoteOptions();
        const view = this.buildViewData();
        const toast = title => ({ data: view, command: { type: 'toast', title } });
        let target, ids;
        if (id || view.picking) {
            const items = view.items.filter(item => item.available && (id ? item.id === id : item.selected));
            if (!items.length) return toast(id ? '这道题暂不可练习' : '请先选择题目');
            if (items.some(item => item.subjectId !== items[0].subjectId)) return toast('请选择同一科目的题目');
            ids = items.map(item => item.id);
            target = { id: items[0].subjectId, bankIds: [...new Set(items.map(item => item.bankId))] };
        } else {
            if (!subjectId && view.eligible.length > 1) return { command: { type: 'pickSubject' } };
            target = subjectId ? view.eligible.find(item => item.id === subjectId) : view.eligible[0];
        }
        if (!target || !target.bankIds[0] || !view.filteredCount) return toast('当前没有可练习的题目');
        if (target.bankIds.length > 100) return toast('题库较多，请先筛选题库');
        const scope = { questionBankId: target.bankIds[0], selectionKind: options.kind, collectionChip: options.chip };
        if (target.bankIds.length > 1) scope.questionBankIds = target.bankIds;
        if (ids) scope.questionIds = ids;
        const identity = this.repository.getAuth && this.repository.getAuth(this.storage).token;
        return preparePracticeRoute(this.storage, this.repository, scope, ids ? { count: ids.length } : undefined).then(({ route }) => {
            if (scope.questionBankIds) route.bankIds = target.bankIds.join(',');
            if (ids && !route.selectionKey) route.ids = ids.join(',');
            Object.assign(route, { subjectId: target.id, selectionKind: options.kind, collectionChip: options.chip });
            return { command: { type: 'navigate', url: '/page/practice/index?' + routeQuery(route) } };
        }).catch(async error => {
            if (error.statusCode !== 404) throw error;
            if (retry) {
                await this.refreshRemote({ force: true });
                if (identity && this.repository.getAuth(this.storage).token !== identity) return null;
                if (!ids) return this.createPracticeCommand({ subjectId: target.id }, false);
            }
            return this.withToast('题库已更新，请重新选择可练习的题目');
        });
    }
}
module.exports = {
    PAGE_SIZE,
    TYPE_FAVORITE,
    TYPE_WRONG,
    WrongBookViewModel,
};
