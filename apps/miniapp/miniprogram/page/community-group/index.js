const { withPageLifecycle } = require('../../utils/page-lifecycle.js')

Page(withPageLifecycle({
  onPullDownRefresh() {
    return this.selectComponent('#community-code').refresh(false)
  },
  getRefreshError() {
    return this.selectComponent('#community-code').data.message
  }
}))
