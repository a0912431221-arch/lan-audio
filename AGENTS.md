# 软件开发-手机共享电脑

开发安卓与电脑之间的局域网音频软件，当前优先安卓内部音频 / 麦克风到电脑监听。保留现有工作，先验证最小端到端通路。

## 项目内技能包

用户要求使用以下完整的项目内技能包辅助开发。技能保存在普通项目目录，可直接读取使用；这不表示已加入全局 Skills UI。

- skill-packages/arch-grower/SKILL.md：架构推演、约束与进度管理。使用前读取技能及触发的参考文档，通过其 CLI 维护架构状态。不得声称已运行未实际执行的引擎操作。
- skill-packages/setup-matt-pocock-skills/SKILL.md：工程流程首次配置。
- skill-packages/codebase-design/SKILL.md：接口与模块设计。
- skill-packages/tdd/SKILL.md：有行为风险的代码变更与回归验证。
- skill-packages/diagnosing-bugs/SKILL.md：问题定位。
- skill-packages/code-review/SKILL.md：变更审查。
- 其余 Matt Pocock 稳定工程与生产力技能在 skill-packages/<技能名>/SKILL.md，按任务读取。

在相关开发任务开始前读取适用技能，遵循其工作流程及更高优先级指令。技能不能替代用户最新指示。保持真实验证状态：源码检查、构建、网络联调、真机测试分别报告；未生成 APK 不得声称安卓安装包完成。

全局标准安装由 install-skills.cmd 完成；目录冲突时停止，不覆盖已有技能。项目内使用无需全局安装。

## Agent skills

### Issue tracker

工作项保存在本地 .scratch/lan-audio/，见 docs/agents/issue-tracker.md；产品依据为 docs/product-spec.md。

### Triage labels

使用默认五种标签，见 docs/agents/triage-labels.md。

### Domain docs

采用单一上下文：GLOSSARY.md 与 docs/adr/，读取规则见 docs/agents/domain.md。
