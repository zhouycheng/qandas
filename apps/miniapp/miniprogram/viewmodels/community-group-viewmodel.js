const repository = require('../repositories/community-group-repository.js');

function formatExpiry(value) {
    const date = new Date(value);
    return `${date.getMonth() + 1}月${date.getDate()}日 ${date.toTimeString().slice(0, 5)}`;
}

class CommunityGroupViewModel {
    constructor(options) { this.repository = options && options.repository || repository; }
    static getInitialData() { return { loading: false, imageUrl: '', expiresAt: '', expiresText: '', message: '', retryable: false }; }
    async load(preview) {
        try {
            const group = await this.repository.load();
            const available = group.available && Date.parse(group.expiresAt) > Date.now();
            const data = {
                loading: false,
                imageUrl: available ? group.imageUrl : '',
                expiresAt: available ? group.expiresAt : '',
                expiresText: available ? formatExpiry(group.expiresAt) : '',
                message: available ? '' : group.expiresAt ? '群二维码已过期，等待更新' : '群二维码更新中，请稍后再试',
                retryable: !available
            };
            return { data, command: available && preview ? { type: 'preview', url: group.imageUrl } : null };
        }
        catch (error) {
            return { data: { ...CommunityGroupViewModel.getInitialData(), message: error.message || '群二维码读取失败，请重试', retryable: true } };
        }
    }
}
module.exports = { CommunityGroupViewModel };
