using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using UnityEditor;
using UnityEditor.AssetImporters;
using UnityEngine;
using Object = UnityEngine.Object;

namespace ZiCode.UnityEditor
{
    [ScriptedImporter(1, ZiCodeAnimationPackage.Extension)]
    public sealed class ZiCodeAnimationImporter : ScriptedImporter
    {
        internal const string ReceiptName = "Studio source SHA-256";
        internal static EditorCurveBinding SpriteBinding => EditorCurveBinding.PPtrCurve("", typeof(SpriteRenderer), "m_Sprite");

        public override void OnImportAsset(AssetImportContext context)
        {
            var textures = new List<Texture2D>();
            var sprites = new List<Sprite>();
            AnimationClip clip = null;
            TextAsset receipt = null;
            try
            {
                RequireTargetEditor();
                var manifest = ZiCodeAnimationPackage.Read(context.assetPath, (description, _, bytes) =>
                {
                    var ordinal = Ordinal(sprites.Count);
                    var texture = DecodeFrame(bytes);
                    textures.Add(texture);
                    texture.name = "Frame " + ordinal + " texture";
                    texture.filterMode = FilterMode.Point;
                    texture.wrapMode = TextureWrapMode.Clamp;
                    var canvas = description.Canvas;
                    var pivot = new Vector2((float)canvas.OriginX / canvas.Width, 1f - (float)canvas.OriginY / canvas.Height);
                    var sprite = Sprite.Create(texture, new Rect(0, 0, canvas.Width, canvas.Height),
                        pivot, 100f, 0, SpriteMeshType.FullRect);
                    sprite.name = "Frame " + ordinal;
                    sprites.Add(sprite);
                });

                clip = new AnimationClip { name = Path.GetFileNameWithoutExtension(context.assetPath), frameRate = 1000f };
                var keys = new ObjectReferenceKeyframe[sprites.Count + 1];
                var elapsed = 0;
                for (var index = 0; index < sprites.Count; index++)
                {
                    keys[index] = new ObjectReferenceKeyframe { time = elapsed / 1000f, value = sprites[index] };
                    elapsed += manifest.Recipe.Frames[index].DurationMs;
                }
                // The final key preserves the last frame's complete hold duration.
                keys[sprites.Count] = new ObjectReferenceKeyframe { time = elapsed / 1000f, value = sprites[sprites.Count - 1] };
                AnimationUtility.SetObjectReferenceCurve(clip, SpriteBinding, keys);
                var settings = AnimationUtility.GetAnimationClipSettings(clip);
                settings.loopTime = manifest.Recipe.Looped;
                AnimationUtility.SetAnimationClipSettings(clip, settings);
                receipt = new TextAsset(ZiCodeAnimationPackage.FileSha256(context.assetPath)) { name = ReceiptName };

                // The identifiers are independent of image bytes, clip name and current duration.
                for (var index = 0; index < sprites.Count; index++)
                {
                    context.AddObjectToAsset("texture-" + Ordinal(index), textures[index]);
                    context.AddObjectToAsset("sprite-" + Ordinal(index), sprites[index]);
                }
                context.AddObjectToAsset("source-digest", receipt);
                context.AddObjectToAsset("clip", clip);
                context.SetMainObject(clip);
            }
            catch (Exception error)
            {
                if (receipt != null) Object.DestroyImmediate(receipt);
                if (clip != null) Object.DestroyImmediate(clip);
                foreach (var sprite in sprites) Object.DestroyImmediate(sprite);
                foreach (var texture in textures) Object.DestroyImmediate(texture);
                context.LogImportError(error.Message);
            }
        }

        internal static void RequireTargetEditor()
        {
            if (Application.platform != RuntimePlatform.WindowsEditor ||
                !Application.unityVersion.StartsWith("6000.0.", StringComparison.Ordinal))
                throw new InvalidOperationException("This adapter targets Unity 6.0 LTS on Windows.");
        }

        internal static Texture2D DecodeFrame(byte[] bytes)
        {
            var texture = new Texture2D(2, 2, TextureFormat.RGBA32, false);
            if (ImageConversion.LoadImage(texture, bytes, markNonReadable: true)) return texture;
            Object.DestroyImmediate(texture);
            throw new InvalidDataException("Unity could not decode a Studio PNG frame.");
        }

        private static string Ordinal(int index) => (index + 1).ToString("000", CultureInfo.InvariantCulture);
    }
}
