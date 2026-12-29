Component({
  properties: {
    visible: {
      type: Boolean,
      value: false
    },
    documentCount: { type: Number, value: 0 },
    draftCount: { type: Number, value: 0 },
    items: {
      type: Array,
      value: []
    },
    unansweredCount: {
      type: Number,
      value: 0
    },
    /** 答题统计由页面计算后传入。 */
    answeredCount: {
      type: Number,
      value: 0
    },
    markedCount: {
      type: Number,
      value: 0
    },
    total: {
      type: Number,
      value: 0
    },
    showStatus: {
      type: Boolean,
      value: true
    }
  },

  methods: {
    handleCloseTap() {
      this.triggerEvent('close')
    },

    handleItemTap(e) {
      this.triggerEvent('jump', {
        index: Number(e.currentTarget.dataset.index)
      })
    },

    noop() {
      return false
    }
  }
})
