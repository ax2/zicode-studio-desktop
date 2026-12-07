# Windows 候选产物的工作流身份验证方案

#989 跟踪 Windows 候选来源证明及正式发行复用。生成工作目前为手动选择，正式发行继续使用现有路径。

## 已核对的边界

- GitHub Actions 的 [OIDC 声明](https://docs.github.com/en/actions/reference/security/oidc)区分 `workflow_sha`、源码提交、`run_id`、`run_attempt`、`event_name` 和 `runner_environment`。`job_workflow_sha` 属于可复用工作流，不能无条件用它替代普通工作流的 `workflow_sha`。
- [GitHub 产物证明](https://docs.github.com/en/actions/concepts/security/artifact-attestations)使用 Sigstore。公开仓库使用公开实例及透明日志，私有仓库使用 GitHub 私有实例，不提供公开透明日志。[可用性依计划和仓库可见性而异](https://docs.github.com/en/code-security/getting-started/github-security-features)，私有仓库需要确认产品资格和读取权限。
- [GitHub CLI 校验说明](https://cli.github.com/manual/gh_attestation_verify)区分证明中的签名证书和可由工作流影响的 predicate。策略使用经过密码学验证的证书身份和验证时间戳，不把任意输入 JSON 或 predicate 自述当成独立权威。Sigstore 的[验证结果示例](https://github.com/sigstore/sigstore-go/blob/main/docs/verification.md)展示证书字段，包括 `buildSignerDigest`、`sourceRepositoryDigest` 和 `runInvocationURI`。
- 已查看的历史 run `47784442997` REST 数据有工作流 ID/path 与 `head_sha`，没有能独立证明实际执行 `workflow_sha` 的字段。当前候选工作流也未生成这些产物证明，因此历史候选不能通过拟议的新门禁。

## 候选来源证明

标准候选在安装器和独立 `receipt.json` 最终定稿之后，对**两个实际文件**生成独立的 GitHub 构建来源证明。生成需要 [GitHub 文档指定的权限](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)，包括 `id-token: write` 和 `attestations: write`。选择 `attest_candidate` 后，独立作业从同一次标准构建下载候选和独立回执，核对两份回执字节、运行编号、尝试次数、工作流、安装包大小和摘要，再分别为安装包和独立回执生成证明。权限只授予独立作业。该作业使用固定的 GitHub 官方 Actions，无需检出或执行候选源码。更新回执后需重新生成证明。

生成前先审查：候选工作流的执行来源和权限、工作流内可能受调用者控制的代码、固定依赖以及授权的标准 profile。签名本身只能证明某个身份对某些字节作出声明，不能单独证明构建脚本无恶意或确实执行了全部预期检查。必要时将构建与证明固定到受控的可复用工作流，并分别校验调用方和签署方身份。

## 发行端拟议校验

发行端先从受控发行流程冻结各自的源码 commit、**被批准的签署工作流 commit**、工作流 ref、run ID 和 attempt。这两种 commit 必须独立取值，不能把 REST 的 `head_sha` 直接代入工作流 SHA。固定工作流必须包含经过审查的证明步骤及其相关权限策略。

对下载并隔离检查过的安装器和独立回执分别执行以下校验，使用本机已审计版本的 `gh`，以参数数组调用，不经 shell 拼接。下面是参数设计，`<...>` 是来自受控发行配置的占位值，不是让用户提供任意 JSON：

```text
gh attestation verify <file> --repo ax2/zicode-studio-desktop
  --signer-workflow ax2/zicode-studio-desktop/.github/workflows/windows-candidate.yml
  --signer-digest <approved-signer-workflow-commit>
  --source-digest <approved-source-commit>
  --source-ref <approved-source-ref>
  --cert-oidc-issuer https://token.actions.githubusercontent.com
  --deny-self-hosted-runners --format json
```

使用默认受信根和在线仓库查询，不接受候选提供的自定义根或未经确认来源的离线 bundle。命令非零退出、超时、输出为空、格式未知或无匹配证明时一律拒绝。`gh` 校验的是所传文件的实际字节；Actions artifact ZIP 的 digest 不等同于安装器 EXE 的 digest。

对于每个文件，仅检查**同一条通过密码学验证的结果**中的 `verificationResult.signature.certificate`，要求：

- `issuer` 为 GitHub Actions OIDC issuer；`sourceRepositoryURI` 和 `sourceRepositoryIdentifier` 分别匹配本仓库 URL 和 ID `1316908048`。
- `buildSignerURI` 指向批准的仓库、工作流和 ref，`buildSignerDigest` 等于被批准的签署工作流 commit，不能使用文件 blob SHA 或源码 SHA 冒充。可复用工作流方案需要单独定义 signer 与 build config 的预期值。
- `sourceRepositoryDigest` 和 `sourceRepositoryRef` 分别匹配冻结的源码 commit 和 ref。
- `buildTrigger` 为 `workflow_dispatch`，`runnerEnvironment` 为 `github-hosted`，`runInvocationURI` 精确等于本仓库指定 run 与 attempt 的 URL。
- 必需字段缺失、多个字段分散在不同证明中、证书身份不匹配、证明无有效时间戳或格式不符合预期时拒绝。即使存在其他未匹配的证明，也只使用一条满足全部条件的验证结果。

两个文件的证书必须绑定同一批准 run、attempt、工作流身份和源码。随后对照 #993 的 Actions 元数据、#995 冻结 Git blob 摘要和 #992 的回执／安装器字节检查。证明和摘要均不替代 Windows Authenticode、更新信任链、发行标签复核或对同一安装包的干净安装与启动验证。

## 实现与验收顺序

1. 明确控制候选工作流代码及签署工作流批准策略，决定普通或可复用工作流，确认公开／私有仓库的资格与读写权限。
2. 在独立的授权测试流程生成两份真实证明。保存最小、脱敏、可复核的成功结果与失败回执，验证实际 `gh --format json` 字段，不用合成 JSON 假装密码学验证成功。
3. 增加独立验证器，自己调用 `gh` 并检查退出状态；不得接受调用方递交的任意“已验证”JSON。针对错误 issuer、仓库 ID、签署／源码 commit、事件、runner、run／attempt、文件字节、缺失字段及不同证明拼接做失败测试。
4. 用同一次真实标准候选的安装器和 receipt 验证，并检查历史未证明候选、不同 run、试验 profile 和重跑失配均被拒绝。最终确认与本版安装回执的 SHA-256 一致。
5. 最后另行设计并审查正式 release 的接线、权限和失败回退。未完成以前保持当前按标签构建路径。

## 消费端草稿

调用方传入独立批准的来源和签署 commit/ref、run/attempt，以及各自的安装器、回执与官方证明包。普通 windows-candidate.yml 由同一 ref 手动触发。签署 commit 和源码 commit 分别核对。校验器直接调用 GitHub CLI，使用默认信任根。剩余发布接线要复核两项签署摘要分别与本轮验证的安装器、独立回执、Windows 安装回执和最终发行附件一致。

默认使用 GitHub CLI 的在线查询。新版 REST 返回单独的链接证明包时，CLI 已负责读取并解码 Snappy。直接验证官方发行样本也通过了这一路径。保留显式传入官方证明包的离线入口，使用同样的受信根和精确身份校验。真实公开构建夹具已确认签名证书字段和时间戳。Studio 的生产工作流仍须生成、验证自己的安装器和回执证明。[GitHub REST 变更](https://docs.github.com/en/rest/about-the-rest-api/breaking-changes?apiVersion=2026-03-10) · [CLI 实现](https://github.com/cli/cli/blob/v2.103.0/pkg/cmd/attestation/api/client.go) · [公开夹具验证回执](https://github.com/ax2/zicode-studio-desktop/issues/989#issuecomment-7488242559)

## 已接通的消费校验

正式接力入口需要独立冻结的版本、源码和签署工作流身份，以及明确的第一次运行编号。启用 `requireAttestations` 后，校验器要求本次构建作业和独立签署作业均成功，独立回执与包内回执逐字节一致，重算锁定的 Git 对象和安装包摘要，再核对两份来源证明。历史元数据检查仍可用于读取旧样本。发行复用入口必须显式启用签署校验。

正式工作流接线应先完成候选验证、清洁安装和启动，然后由发布作业使用仓库 `GITHUB_TOKEN` 创建指向同一源码的新标签，再核对标签与发行附件。通过工作流令牌触发的标签事件不会再开启按标签打包的工作流。现有标签只有在已指向同一已验证提交时可复用；冲突时退出，保持原指向。普通标签发布继续采用现有打包路径。[GitHub 工作流触发规则](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)

## 正式发行复用入口草稿

在仓库的 `main` 手动运行 `Desktop release`，选择 Windows，提供 `windows_candidate` 审批 JSON。它包含候选首次运行的数字 `runId`、`candidateId`、`receiptId`，以及分别核准的 `sourceCommit`、`sourceRef`、`workflowSha`。留空使用现有的按标签构建入口。

正式作业先从指定运行读取来源与工件信息，复核两份回执、签名证明和冻结输入，再把验证通过的同一安装包放入正式 Windows 验收流程。原有的源代码检查、干净安装、启动、显式指定的资料检查和发行清单规则继续执行。Explorer 桥接 DLL 的签署回执摘要用于校验从实际安装包解出的 DLL。当前验签保留 GitHub 来源证明和 Windows 发布者验证各自的边界。

发行作业核对实际上传清单与已签署候选的摘要和字节数一致后，创建缺失的新标签并发布。选择仅验收时保留同一份安装器和回执。待真实 Windows 候选通过一次完整接力后，再启用例行复用。[GitHub 工件下载摘要校验](https://github.com/actions/download-artifact/blob/9000827ccba6bdab643e8b6fd33ac0654aef8333/action.yml)
