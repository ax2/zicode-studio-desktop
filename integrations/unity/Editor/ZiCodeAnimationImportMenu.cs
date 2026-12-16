using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;

namespace ZiCode.UnityEditor
{
    internal static class ZiCodeAnimationImportMenu
    {
        private const string ImportMenu = "Assets/ZiCode/Import Studio PNG Animation…";
        private const string UpdateMenu = "Assets/ZiCode/Reimport Selected Studio Animation…";
        private const ImportAssetOptions SynchronousImport = ImportAssetOptions.ForceSynchronousImport | ImportAssetOptions.ForceUpdate;

        [MenuItem(ImportMenu)]
        private static void Import()
        {
            var manifest = ChooseManifest();
            if (string.IsNullOrEmpty(manifest)) return;
            var path = EditorUtility.SaveFilePanelInProject("Import Studio animation", "animation",
                ZiCodeAnimationPackage.Extension, "Choose a new animation asset under Assets.");
            if (!string.IsNullOrEmpty(path)) RunMenu(() => ImportFromManifest(manifest, path, false));
        }

        [MenuItem(UpdateMenu, true)]
        private static bool CanUpdate() => Selection.activeObject != null &&
            AssetImporter.GetAtPath(AssetDatabase.GetAssetPath(Selection.activeObject)) is ZiCodeAnimationImporter;

        [MenuItem(UpdateMenu)]
        private static void Update()
        {
            var path = AssetDatabase.GetAssetPath(Selection.activeObject);
            var manifest = ChooseManifest();
            if (string.IsNullOrEmpty(manifest)) return;
            if (!EditorUtility.DisplayDialog("Reimport Studio animation",
                "Replace the selected animation's source with the new Studio PNG sequence? Existing references to the clip are kept.",
                "Reimport", "Cancel")) return;
            RunMenu(() => ImportFromManifest(manifest, path, true));
        }

        private static string ChooseManifest() => EditorUtility.OpenFilePanel("Choose a Studio PNG sequence manifest", "", "json");

        private static void RunMenu(Action operation)
        {
            try { operation(); }
            catch (Exception error) { EditorUtility.DisplayDialog("Studio animation could not be imported", error.Message, "OK"); }
        }

        internal static void ImportFromManifest(string manifestPath, string assetPath, bool replace)
        {
            ZiCodeAnimationImporter.RequireTargetEditor();
            if (string.IsNullOrEmpty(assetPath) || !assetPath.StartsWith("Assets/", StringComparison.Ordinal) ||
                !assetPath.EndsWith("." + ZiCodeAnimationPackage.Extension, StringComparison.OrdinalIgnoreCase))
                throw new IOException("Select a ZiCode animation asset under Assets.");

            var assets = Path.GetFullPath(Application.dataPath);
            var project = Directory.GetParent(assets).FullName;
            var destination = Path.GetFullPath(Path.Combine(project, assetPath));
            if (!destination.StartsWith(assets + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new IOException("Animation destination must stay inside Assets.");
            for (var folder = Directory.GetParent(destination); folder != null; folder = folder.Parent)
            {
                ZiCodeAnimationPackage.RejectReparsePoint(folder.FullName);
                if (string.Equals(folder.FullName, assets, StringComparison.OrdinalIgnoreCase)) break;
            }

            string previousSha = null;
            string guid = null;
            long localId = 0;
            if (replace)
            {
                if (!(AssetImporter.GetAtPath(assetPath) is ZiCodeAnimationImporter))
                    throw new IOException("The selected asset is not a Studio animation.");
                ZiCodeAnimationPackage.RejectReparsePoint(destination + ".meta");
                ZiCodeAnimationPackage.Read(destination);
                previousSha = ZiCodeAnimationPackage.FileSha256(destination);
                var oldClip = AssetDatabase.LoadMainAssetAtPath(assetPath) as AnimationClip;
                if (oldClip == null || !AssetDatabase.TryGetGUIDAndLocalFileIdentifier(oldClip, out guid, out localId))
                    throw new IOException("The original animation could not be identified.");
            }

            var library = Path.Combine(project, "Library");
            ZiCodeAnimationPackage.RejectReparsePoint(library);
            var staged = Path.Combine(library, "zicode-animation-" + Guid.NewGuid().ToString("N") + ".tmp");
            var importStarted = false;
            try
            {
                var manifest = ZiCodeAnimationPackage.Pack(manifestPath, staged, frame =>
                {
                    // A decoder failure must be caught before replacing the original package.
                    UnityEngine.Object.DestroyImmediate(ZiCodeAnimationImporter.DecodeFrame(frame));
                });
                var digest = ZiCodeAnimationPackage.FileSha256(staged);
                ZiCodeAnimationPackage.Publish(staged, destination, previousSha, () =>
                {
                    importStarted = true;
                    AssetDatabase.ImportAsset(assetPath, SynchronousImport);
                    var clip = AssetDatabase.LoadMainAssetAtPath(assetPath) as AnimationClip;
                    var receipt = AssetDatabase.LoadAllAssetsAtPath(assetPath).OfType<TextAsset>()
                        .SingleOrDefault(asset => asset.name == ZiCodeAnimationImporter.ReceiptName);
                    if (clip == null || receipt == null || receipt.text != digest)
                        throw new IOException("Unity did not import the new animation package.");
                    if (replace && (!AssetDatabase.TryGetGUIDAndLocalFileIdentifier(clip, out var currentGuid, out long currentId) ||
                                    currentGuid != guid || currentId != localId))
                        throw new IOException("Unity changed the animation reference during reimport.");
                    var curve = AnimationUtility.GetObjectReferenceCurve(clip, ZiCodeAnimationImporter.SpriteBinding);
                    var expectedDuration = manifest.Recipe.Frames.Sum(frame => frame.DurationMs) / 1000f;
                    if (curve == null || curve.Length != manifest.Recipe.Frames.Length + 1 ||
                        Math.Abs(clip.length - expectedDuration) > 0.001f ||
                        AnimationUtility.GetAnimationClipSettings(clip).loopTime != manifest.Recipe.Looped)
                        throw new IOException("Unity did not retain the expected frames, duration or loop setting.");
                });
            }
            catch
            {
                // The original source was restored if the new import could not be verified.
                if (importStarted)
                {
                    if (replace && File.Exists(destination)) AssetDatabase.ImportAsset(assetPath, SynchronousImport);
                    else AssetDatabase.Refresh();
                }
                throw;
            }
            finally
            {
                if (File.Exists(staged)) File.Delete(staged);
            }
        }
    }
}
