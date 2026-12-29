const practiceRepository = require('../repositories/practice-repository.js');
const remote = require('../repositories/remote-data-repository.js');
const { describeAuth } = require('../utils/auth-session.js');
const { feedbackEntry } = require('../utils/feedback-entry.js');
const { selectHomeExam } = require('../utils/exam-countdown.js');
const { normalizePreferences, describeChoiceLabel } = require('../utils/preferences.js');
const { DEFAULT_ORDER } = require('../utils/practice-layout.js');
const { maskEmail } = require('../utils/auth-form.js');
const LOGIN_URL = '/page/login/index';
const ACCOUNT_URL = '/page/account/index';
const SETTINGS_URL = '/page/settings/index';
// 「我的」集中提供账号、独立学习设置与关于入口。
const { AGREEMENT_TEXT, PRIVACY_TEXT } = require('../utils/legal-content.js');
function createNullStorage() {
    return {
        get() {
            return 0;
        },
        keys() {
            return [];
        },
        remove() { }
    };
}
/** 未登录时的资料头；读身份失败也用它，保证 tabBar 页面不会白屏 */
function createGuestAuthView() {
    return {
        loggedIn: false,
        displayName: '点击登录',
        avatarUrl: '',
        accountTag: '未登录',
        emailMasked: ''
    };
}
function getInitialMyViewData() {
    return {
        auth: createGuestAuthView(),
        exam: { configured: false },
        learningTools: [],
        serviceRows: [],
        links: [
            { key: 'agreement', title: '用户协议' },
            { key: 'privacy', title: '隐私政策' }
        ],
        // 弹层：'' | agreement | privacy
        sheet: '',
        sheetTitle: '',
        sheetBody: ''
    };
}
function describeLayout(preferences) {
    if (preferences.layoutMode === 'custom') {
        const stem = preferences.practiceStemPercent;
        return '分屏 ' + stem + '/' + (100 - stem);
    }
    return preferences.moduleOrder.join() === DEFAULT_ORDER.join() ? '顺序模式' : '已调整顺序';
}
class MyViewModel {
    constructor(options) {
        const normalizedOptions = options || {};
        this.repository = normalizedOptions.repository || practiceRepository;
        this.storage = normalizedOptions.storage || createNullStorage();
        this.now = normalizedOptions.now || Date.now;
    }
    refreshRemote(options) {
        return Promise.all([
            this.repository.refreshRemote(this.storage, 'profile', options),
            remote.refreshFeedbackSummary(this.storage)
        ]).then(() => ({ data: Object.assign(this.projectRemote(), { profileError: '' }) }))
            .catch((error) => ({ data: { profileError: error.message }, command: { type: 'toast', title: error.message } }));
    }
    projectRemote() {
        remote.getProfile(this.storage);
        const data = this.load().data;
        delete data.sheet;
        delete data.sheetTitle;
        delete data.sheetBody;
        return data;
    }
    static getInitialData() {
        return getInitialMyViewData();
    }
    load() {
        const preferences = normalizePreferences(this.repository.getPreferences(this.storage));
        const auth = this.readAuthView();
        const summary = remote.getFeedbackSummary(this.storage);
        const unread = auth.loggedIn && summary.questionUnreadCount + summary.courseRequestUnreadCount > 0;
        const serviceRows = [
            { key: 'feedback', title: '反馈与处理结果', unread },
            { key: 'about', title: '关于题小搭', icon: 'info' }
        ];
        if (auth.loggedIn) {
            serviceRows.unshift({ key: 'security', title: '账号与安全', icon: 'shield' });
        }
        return {
            data: Object.assign(getInitialMyViewData(), {
                auth,
                exam: selectHomeExam(preferences.examCountdowns, this.now()),
                learningTools: [
                    { key: 'practice', title: '答题偏好', value: describeChoiceLabel(preferences, 'fontSize') + '字号', iconUrl: '/assets/my/practice.svg' },
                    { key: 'layout', title: '自定义布局', value: describeLayout(preferences), iconUrl: '/assets/my/layout.svg' }
                ],
                serviceRows
            })
        };
    }
    /** 没有昵称时，避免将身份模块回退的完整邮箱显示在标题中。 */
    readAuthView() {
        try {
            const auth = this.repository.getAuth(this.storage);
            const view = describeAuth(auth);
            if (!view.loggedIn) {
                return createGuestAuthView();
            }
            return {
                loggedIn: true,
                displayName: view.displayName === view.email ? '题小搭用户' : view.displayName,
                avatarUrl: view.avatarUrl,
                accountTag: view.accountTag,
                emailMasked: maskEmail(view.email)
            };
        }
        catch (error) {
            return createGuestAuthView();
        }
    }
    /** 行点击：账号 / 学习设置 / 关于 / 协议，退出登录由页面加确认弹窗后调 logout() */
    tapRow(key) {
        if (key === 'feedback')
            return feedbackEntry(this.storage);
        if (key === 'account' || key === 'profile') {
            const auth = this.readAuthView();
            return {
                command: {
                    type: 'navigate',
                    url: auth.loggedIn ? ACCOUNT_URL : LOGIN_URL
                }
            };
        }
        if (key === 'practice') {
            return {
                command: {
                    type: 'navigate',
                    url: SETTINGS_URL
                }
            };
        }
        if (key === 'security') {
            return {
                command: {
                    type: 'navigate',
                    url: this.readAuthView().loggedIn ? '/page/account-security-hub/index' : LOGIN_URL
                }
            };
        }
        if (key === 'layout') {
            return {
                command: {
                    type: 'navigate',
                    url: '/page/practice-layout/index'
                }
            };
        }
        if (key === 'countdown' || key === 'add-countdown') {
            return { command: { type: 'navigate', url: '/page/exam-countdown/index' + (key === 'add-countdown' ? '?add=1' : '') } };
        }
        if (key === 'about') {
            return { command: { type: 'navigate', url: '/page/about/index' } };
        }
        if (key === 'account-deletion') return { command: { type: 'navigate', url: this.readAuthView().loggedIn ? '/page/account-deletion/index' : LOGIN_URL } };
        if (key === 'agreement') {
            return this.openSheet('agreement');
        }
        if (key === 'privacy') {
            return this.openSheet('privacy');
        }
        return null;
    }
    openSheet(name) {
        if (name === 'agreement') {
            return {
                data: {
                    sheet: 'agreement',
                    sheetTitle: '用户协议',
                    sheetBody: AGREEMENT_TEXT
                }
            };
        }
        if (name === 'privacy') {
            return {
                data: {
                    sheet: 'privacy',
                    sheetTitle: '隐私政策',
                    sheetBody: PRIVACY_TEXT
                }
            };
        }
        return null;
    }
    closeSheet() {
        return {
            data: {
                sheet: ''
            }
        };
    }
    /** 退出登录：只清身份，本机学习数据保留 */
    logout() {
        if (!this.readAuthView().loggedIn) {
            return {
                command: {
                    type: 'toast',
                    title: '当前没有登录状态'
                }
            };
        }
        this.repository.logout(this.storage);
        return {
            data: this.load().data,
            command: {
                type: 'toast',
                title: '已退出登录'
            }
        };
    }
}
module.exports = {
    AGREEMENT_TEXT,
    MyViewModel,
    PRIVACY_TEXT
};
