const { summarizeBankProgress } = require('../utils/practice-progress.js');
function splitSubjectName(name) {
    const match = name.match(/^(.*?)\s*(（[^（）]*）|\([^()]*\))$/);
    return match && match[1].trim() ? { title: match[1].trim(), version: match[2] } : { title: name, version: '' };
}
function chapterMetaText(stats, hasProgress) {
    if (!stats) {
        return '';
    }
    return hasProgress ? `${stats.answered}/${stats.total}` : stats.totalText;
}
function buildBankView(subjects, detail, { subjectStats, rows, chapterGroups }) {
    return {
        subjectId: detail.id,
        subject: buildSubjectView(detail),
        stats: subjectStats,
        subjects: subjects.map((subject) => ({
            id: subject.id,
            name: subject.name,
            wrapAtSpaces: /\s/.test(subject.name),
            displayName: splitSubjectName(subject.name),
            theme: subject.theme,
            active: subject.id === detail.id
        })),
        rows,
        chapterGroups,
        showBankTitles: (detail.bankCount > 1 || detail.banks.length > 1),
        listEmptyText: '这个科目还没有章节'
    };
}
function buildChapterRows(detail, bank, chapters) {
    if (!chapters)
        return [];
    const choices = chapters.filter(chapter => chapter.questionCount > 0);
    if (!chapters.length || chapters.reduce((count, chapter) => count + chapter.questionCount, 0) < bank.questionCount) {
        choices.push({ id: '', name: '全部题目', questionCount: bank.questionCount, progress: bank.progress });
    }
    return choices.map(chapter => {
        const stats = summarizeBankProgress({}, chapter);
        return {
            id: bank.id + ':' + chapter.id, bankId: bank.id, chapterId: chapter.id, subjectId: detail.id,
            title: chapter.name,
            wholeBank: !chapter.id && choices.length === 1,
            displayTitle: !chapter.id && choices.length === 1 ? bank.name : chapter.name,
            questionCount: chapter.questionCount, metaText: chapterMetaText(stats, stats.hasProgress),
            answered: stats.answered, progressPercent: stats.progressPercent, hasProgress: stats.hasProgress,
            isComplete: chapter.questionCount > 0 && stats.answered >= chapter.questionCount
        };
    });
}
function groupChapterRows(rows, detail) {
    const byBank = new Map();
    for (const row of rows) {
        if (!byBank.has(row.bankId)) byBank.set(row.bankId, []);
        byBank.get(row.bankId).push(row);
    }
    return (detail && detail.banks || []).filter(bank => byBank.has(bank.id)).map(bank => {
        const items = byBank.get(bank.id);
        return { id: bank.id, name: bank.name, rows: items, wholeBank: !!items[0].wholeBank };
    });
}
function searchParts(value, keyword) {
    const at = value.toLowerCase().indexOf(keyword);
    if (at < 0) return [value, '', ''];
    return [value.slice(0, at), value.slice(at, at + keyword.length), value.slice(at + keyword.length)];
}
function buildSearchRows(bank, rows, text) {
    const keyword = text.toLowerCase();
    const bankMatch = bank.name.toLowerCase().includes(keyword);
    return rows.filter(row => bankMatch || row.title.toLowerCase().includes(keyword)).map(row => {
        const source = [bank.subjectName, !row.wholeBank && bank.name].filter(Boolean).join(' · ');
        return {
            id: row.id, bankId: row.bankId, chapterId: row.chapterId, subjectId: row.subjectId,
            chapterTitle: row.displayTitle, titleParts: searchParts(row.displayTitle, keyword),
            sourceParts: searchParts(source, keyword),
            metaText: row.hasProgress ? `已答 ${row.metaText} 题` : row.metaText
        };
    });
}
function buildSubjectView(detail) {
    return {
        id: detail.id,
        name: detail.name,
        wrapAtSpaces: /\s/.test(detail.name),
        theme: detail.theme,
        description: detail.description,
        bankCount: detail.bankCount,
        questionCount: detail.questionCount
    };
}
module.exports = { splitSubjectName, buildBankView, buildChapterRows, groupChapterRows, buildSearchRows, chapterMetaText };
