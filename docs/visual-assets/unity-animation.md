# 在 Unity 导入 Studio 动画

这条流程面向 Windows 上的 Unity 6.0 LTS（`6000.0.x`）。Studio 使用现有的 **PNG 序列** 导出，Unity 使用 [ZiCode Editor 适配器](../../integrations/unity/Editor/) 导入图集或独立帧生成的序列。适配器只处理绑定根级 `SpriteRenderer` 的二维动画。

1. 将适配器目录的三个 `.cs` 文件放到 Unity 项目的 `Assets/Editor/ZiCode/`，等 Unity 编译完成。
2. 在 Studio 视觉资产中心设置帧顺序、时长、锚点和循环，选择 **PNG 序列** 并确认导出。保留完整的 `manifest.json` 和 `frames` 目录。
3. 在 Unity 的 **Assets > ZiCode > Import Studio PNG Animation…** 选择导出的 `manifest.json`，然后在 `Assets` 内选择新文件名。创建的 `.zicodeanimation` 主资源是可赋给 Animator 的 `AnimationClip`。
4. 修改 Studio 配方后导出到新目录。在 Unity 选中原来的 `.zicodeanimation`，执行 **Assets > ZiCode > Reimport Selected Studio Animation…**，选择新版 `manifest.json` 并确认。

包内保留原始清单与逐帧 PNG，并按清单检查每帧摘要。导入使用帧的透明画布、锚点、毫秒时长和循环设置。重导入沿用同一个文件路径与 `.meta`，使用固定的 `clip` 和按顺序编号的帧对象标识。选定资源先验包和解码，再原位替换；导入验证失败时恢复上一份源文件。保留 Unity 工程中原有的 Animator、场景及其他资源。按帧编号分别建立的引用会随新版同一编号的帧更新，删减的帧编号随导入消失。 [Unity 自定义导入器](https://docs.unity3d.com/6000.0/Documentation/Manual/ScriptedImporters.html) · [Unity 子资源标识](https://docs.unity3d.com/6000.0/Documentation/ScriptReference/AssetImporters.AssetImportContext.AddObjectToAsset.html) · [Unity 资源元数据](https://docs.unity3d.com/6000.0/Documentation/Manual/AssetMetadata.html)

## 验证记录

本机通过 PowerShell 运行了包协议和文件保护检查。相同输入产生相同包字节，清单和 PNG 逐字节一致。文件被篡改或清单包含目录跳转时拒绝导入。合成导入失败后，原包、相邻 `.meta` 与旁侧工程文件保持原字节。测试输出含两个可复用的 PNG 序列和独立的文件验证目录。另用现成的 Windows Studio 探针在隔离资料中完成实际 PNG 序列导出，适配器从 Windows 扩展路径读回并保留了原文件、非等间隔帧时长、锚点和循环设置。

```powershell
pwsh -File docs/visual-assets/verify-animation-unity.ps1 -OutputRoot .cache/unity-animation-sample
```

真实编译、导入和重导入验收使用新建的 Windows [Unity 6000.0.64f1](https://unity.com/releases/editor/whats-new/6000.0.64f1) 黄金工程。本机尚无该 Editor。将适配器和 [黄金工程检查器](ZiCodeAnimationGolden.cs) 复制到独立空白工程的 `Assets/Editor/ZiCode/`，使用上一步生成的独立样例输入。

```powershell
$env:ZICODE_UNITY_GOLDEN_INPUT = (Resolve-Path .cache/unity-animation-sample).Path
$env:ZICODE_UNITY_GOLDEN_PROJECT = '<Windows 临时 Unity 工程的绝对路径>'
& '<Unity.exe 的绝对路径>' -batchmode -nographics -quit `
    -projectPath $env:ZICODE_UNITY_GOLDEN_PROJECT `
    -executeMethod ZiCode.UnityEditor.ZiCodeAnimationGolden.Run `
    -logFile (Join-Path $env:ZICODE_UNITY_GOLDEN_INPUT 'editor-golden.log')
```

检查日志中的 `ZICODE_UNITY_GOLDEN_PASS`。检查器为首版剪辑创建一个独立 Animator Controller，重导入后验证新时序以及原有的剪辑与帧引用，同时核对 Controller 与 `.meta` 的文件摘要。真实 Editor 的成功回执独立记录。[Unity 动画对象引用曲线](https://docs.unity3d.com/6000.0/Documentation/ScriptReference/AnimationUtility.SetObjectReferenceCurve.html)
