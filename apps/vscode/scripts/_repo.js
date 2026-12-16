/**
 * _repo.js — 测试脚本用的仓库路径助手（monorepo 布局）
 *   APP  = apps/vscode
 *   CORE = packages/core
 *   HOST = packages/host
 *   UI   = packages/ui
 */
const path = require('path');

const APP = path.join(__dirname, '..');
const ROOT = path.join(APP, '..', '..');

module.exports = {
    APP,
    ROOT,
    CORE: path.join(ROOT, 'packages', 'core'),
    HOST: path.join(ROOT, 'packages', 'host'),
    UI: path.join(ROOT, 'packages', 'ui'),
};
