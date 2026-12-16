using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Animations;
using UnityEngine;

namespace ZiCode.UnityEditor
{
    // Install this checker only in the disposable golden project.
    public static class ZiCodeAnimationGolden
    {
        public static void Run()
        {
            var sample = Environment.GetEnvironmentVariable("ZICODE_UNITY_GOLDEN_INPUT");
            var project = Environment.GetEnvironmentVariable("ZICODE_UNITY_GOLDEN_PROJECT");
            const string folder = "Assets/ZiCodeGolden";
            if (Application.unityVersion != "6000.0.64f1" || string.IsNullOrEmpty(sample) ||
                string.IsNullOrEmpty(project) || !string.Equals(Path.GetFullPath(Path.Combine(project, "Assets")),
                    Path.GetFullPath(Application.dataPath), StringComparison.OrdinalIgnoreCase) || Directory.Exists(folder))
                throw new InvalidOperationException("Use the designated new Unity 6000.0.64f1 golden project.");
            AssetDatabase.CreateFolder("Assets", "ZiCodeGolden");
            const string path = folder + "/Hero.zicodeanimation";
            const string controllerPath = folder + "/Consumer.controller";
            var first = Path.Combine(sample, "studio-first", "manifest.json");
            var updated = Path.Combine(sample, "studio-reexport", "manifest.json");

            ZiCodeAnimationImportMenu.ImportFromManifest(first, path, false);
            var clip = AssetDatabase.LoadMainAssetAtPath(path) as AnimationClip;
            AssertClip(clip, 0.125f, 0.4f, true);
            var clipId = Identity(clip);
            var originalSprite = AnimationUtility.GetObjectReferenceCurve(clip, ZiCodeAnimationImporter.SpriteBinding)[0].value;
            var spriteId = Identity(originalSprite);
            AnimatorController.CreateAnimatorControllerAtPathWithClip(controllerPath, clip);
            AssetDatabase.SaveAssets();
            var consumerSha = ZiCodeAnimationPackage.FileSha256(controllerPath);
            var metaSha = ZiCodeAnimationPackage.FileSha256(path + ".meta");

            ZiCodeAnimationImportMenu.ImportFromManifest(updated, path, true);
            AssetDatabase.ImportAsset(controllerPath, ImportAssetOptions.ForceSynchronousImport | ImportAssetOptions.ForceUpdate);
            var consumer = AssetDatabase.LoadAssetAtPath<AnimatorController>(controllerPath);
            var restoredClip = consumer.animationClips.Single();
            AssertClip(restoredClip, 0.35f, 0.5f, false);
            var sprite = AnimationUtility.GetObjectReferenceCurve(restoredClip, ZiCodeAnimationImporter.SpriteBinding)[0].value;
            if (Identity(restoredClip) != clipId || Identity(sprite) != spriteId ||
                ZiCodeAnimationPackage.FileSha256(controllerPath) != consumerSha ||
                ZiCodeAnimationPackage.FileSha256(path + ".meta") != metaSha)
                throw new InvalidDataException("The existing Unity reference or serialized asset changed during reimport.");
            Debug.Log("ZICODE_UNITY_GOLDEN_PASS " + Application.unityVersion + " clip=" + clipId + " firstSprite=" + spriteId);
        }

        private static string Identity(UnityEngine.Object value)
        {
            if (!AssetDatabase.TryGetGUIDAndLocalFileIdentifier(value, out string guid, out long localId))
                throw new InvalidDataException("The imported Unity object lacks a persistent reference.");
            return guid + "/" + localId;
        }

        private static void AssertClip(AnimationClip clip, float changeTime, float duration, bool looped)
        {
            if (clip == null) throw new InvalidDataException("The Studio clip is missing.");
            var keys = AnimationUtility.GetObjectReferenceCurve(clip, ZiCodeAnimationImporter.SpriteBinding);
            if (keys == null || keys.Length != 3 || Math.Abs(keys[1].time - changeTime) > 0.001f ||
                Math.Abs(clip.length - duration) > 0.001f || AnimationUtility.GetAnimationClipSettings(clip).loopTime != looped)
                throw new InvalidDataException("Unity changed the expected frame timing or loop state.");
        }
    }
}
