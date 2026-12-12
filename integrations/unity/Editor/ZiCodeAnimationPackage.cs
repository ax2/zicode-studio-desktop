using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;

namespace ZiCode.UnityEditor
{
    public static class ZiCodeAnimationPackage
    {
        public const string Extension = "zicodeanimation";
        private const string ManifestName = "manifest.json";
        private const int MaxManifestBytes = 256 * 1024;
        private const int MaxFrameBytes = 17 * 1024 * 1024;
        private const long MaxPackageBytes = 144L * 1024 * 1024;
        private static readonly DateTimeOffset ZipDate = new DateTimeOffset(1980, 1, 1, 0, 0, 0, TimeSpan.Zero);
        private static readonly byte[] PngHeader = { 137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82 };

        [DataContract]
        public sealed class Manifest
        {
            [DataMember(Name = "schemaVersion", IsRequired = true)] public int SchemaVersion;
            [DataMember(Name = "format", IsRequired = true)] public string Format;
            [DataMember(Name = "canvas", IsRequired = true)] public Canvas Canvas;
            [DataMember(Name = "recipe", IsRequired = true)] public Recipe Recipe;
            [DataMember(Name = "frameFiles", IsRequired = true)] public string[] FrameFiles;
            [DataMember(Name = "fileSha256", IsRequired = true)] public Dictionary<string, string> FileSha256;
        }

        [DataContract]
        public sealed class Canvas
        {
            [DataMember(Name = "width", IsRequired = true)] public int Width;
            [DataMember(Name = "height", IsRequired = true)] public int Height;
            [DataMember(Name = "originX", IsRequired = true)] public int OriginX;
            [DataMember(Name = "originY", IsRequired = true)] public int OriginY;
        }

        [DataContract]
        public sealed class Recipe
        {
            [DataMember(Name = "looped", IsRequired = true)] public bool Looped;
            [DataMember(Name = "frames", IsRequired = true)] public Frame[] Frames;
        }

        [DataContract]
        public sealed class Frame
        {
            [DataMember(Name = "durationMs", IsRequired = true)] public int DurationMs;
        }

        public static Manifest Pack(string manifestPath, string newPackagePath, Action<byte[]> preflightFrame = null)
        {
            if (!string.Equals(Path.GetFileName(manifestPath), ManifestName, StringComparison.Ordinal))
                throw new InvalidDataException("Select manifest.json from a Studio PNG sequence export.");
            var root = Path.GetDirectoryName(Path.GetFullPath(manifestPath));
            RejectReparsePoint(root);
            RejectReparsePoint(Path.Combine(root, "frames"));
            var bytes = ReadFile(manifestPath, MaxManifestBytes);
            var manifest = Parse(bytes);
            var created = false;
            try
            {
                using (var stream = new FileStream(newPackagePath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    created = true;
                    using (var archive = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
                    {
                        WriteEntry(archive, ManifestName, bytes);
                        long size = bytes.Length;
                        foreach (var name in manifest.FrameFiles)
                        {
                            var frame = ReadFile(Path.Combine(root, name.Replace('/', Path.DirectorySeparatorChar)), MaxFrameBytes);
                            size += frame.Length;
                            ValidateFrame(manifest, name, frame, size);
                            preflightFrame?.Invoke(frame);
                            WriteEntry(archive, name, frame);
                        }
                    }
                    if (stream.Length > MaxPackageBytes)
                        throw new InvalidDataException("Unity animation package is too large.");
                    stream.Flush(flushToDisk: true);
                }
                return manifest;
            }
            catch
            {
                if (created) File.Delete(newPackagePath);
                throw;
            }
        }

        public static Manifest Read(string path, Action<Manifest, string, byte[]> onFrame = null)
        {
            RejectReparsePoint(path);
            using (var file = File.OpenRead(path))
            {
                if (file.Length > MaxPackageBytes)
                    throw new InvalidDataException("Unity animation package is too large.");
                using (var archive = new ZipArchive(file, ZipArchiveMode.Read))
                {
                    var bytes = ReadEntry(archive, ManifestName, MaxManifestBytes);
                    var manifest = Parse(bytes);
                    if (archive.Entries.Count != manifest.FrameFiles.Length + 1)
                        throw new InvalidDataException("Unity animation package contains unexpected entries.");
                    long size = bytes.Length;
                    foreach (var name in manifest.FrameFiles)
                    {
                        var frame = ReadEntry(archive, name, MaxFrameBytes);
                        size += frame.Length;
                        ValidateFrame(manifest, name, frame, size);
                        onFrame?.Invoke(manifest, name, frame);
                    }
                    return manifest;
                }
            }
        }

        public static string FileSha256(string path)
        {
            RejectReparsePoint(path);
            using (var input = File.OpenRead(path))
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
        }

        // Replace only the selected package; Unity's sibling .meta owns its GUID.
        public static void Publish(string staged, string destination, string previousSha256, Action verifyImport)
        {
            var importedSha = FileSha256(staged);
            var backup = staged + ".previous";
            if (previousSha256 == null)
            {
                if (File.Exists(destination + ".meta"))
                    throw new IOException("The new animation path already has Unity metadata.");
                File.Move(staged, destination);
            }
            else
            {
                if (FileSha256(destination) != previousSha256)
                    throw new IOException("The selected animation changed after confirmation.");
                File.Replace(staged, destination, backup);
            }

            try
            {
                verifyImport();
            }
            catch (Exception error)
            {
                try
                {
                    if (FileSha256(destination) != importedSha)
                        throw new IOException("The selected animation changed during import.");
                    if (previousSha256 == null) File.Delete(destination);
                    else File.Replace(backup, destination, null);
                }
                catch (Exception rollback)
                {
                    throw new AggregateException("Animation rollback could not finish. Keep any recovery copy at " + backup, error, rollback);
                }
                throw;
            }
            if (previousSha256 != null) File.Delete(backup);
        }

        private static Manifest Parse(byte[] bytes)
        {
            Manifest manifest;
            using (var stream = new MemoryStream(bytes, writable: false))
            {
                var serializer = new DataContractJsonSerializer(typeof(Manifest),
                    new DataContractJsonSerializerSettings { UseSimpleDictionaryFormat = true });
                manifest = (Manifest)serializer.ReadObject(stream);
            }
            if (manifest == null || manifest.SchemaVersion != 1 || manifest.Format != "pngSequence" ||
                manifest.Recipe?.Frames == null || manifest.FrameFiles == null || manifest.FileSha256 == null)
                throw new InvalidDataException("Expected a Studio PNG sequence manifest, schema 1.");
            var count = manifest.Recipe.Frames.Length;
            var canvas = manifest.Canvas;
            if (count < 1 || count > 128 || manifest.FrameFiles.Length != count || manifest.FileSha256.Count != count ||
                canvas == null || canvas.Width < 1 || canvas.Width > 2048 || canvas.Height < 1 || canvas.Height > 2048 ||
                (long)canvas.Width * canvas.Height * count > 32L * 1024 * 1024 ||
                canvas.OriginX < 0 || canvas.OriginX > canvas.Width || canvas.OriginY < 0 || canvas.OriginY > canvas.Height)
                throw new InvalidDataException("Studio animation frame count or canvas is outside supported bounds.");
            var duration = 0;
            for (var index = 0; index < count; index++)
            {
                var name = "frames/frame-" + (index + 1).ToString("000", CultureInfo.InvariantCulture) + ".png";
                var frame = manifest.Recipe.Frames[index];
                if (manifest.FrameFiles[index] != name || !manifest.FileSha256.ContainsKey(name) ||
                    frame == null || frame.DurationMs < 1 || frame.DurationMs > 60_000)
                    throw new InvalidDataException("Invalid Studio animation frame order, SHA-256 inventory or duration.");
                duration += frame.DurationMs;
            }
            if (duration > 60_000) throw new InvalidDataException("Studio animation exceeds 60 seconds.");
            return manifest;
        }

        private static void ValidateFrame(Manifest manifest, string name, byte[] contents, long totalSize)
        {
            if (totalSize > MaxPackageBytes || contents.Length < 33)
                throw new InvalidDataException("Invalid PNG size in Studio animation.");
            for (var index = 0; index < PngHeader.Length; index++)
                if (contents[index] != PngHeader[index]) throw new InvalidDataException("Expected a PNG frame.");
            if (ReadInt(contents, 16) != manifest.Canvas.Width || ReadInt(contents, 20) != manifest.Canvas.Height)
                throw new InvalidDataException("PNG frame dimensions differ from the Studio canvas.");
            using (var sha = SHA256.Create())
            {
                var actual = BitConverter.ToString(sha.ComputeHash(contents)).Replace("-", "");
                if (!string.Equals(actual, manifest.FileSha256[name], StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("PNG frame differs from its Studio SHA-256 receipt.");
            }
        }

        private static int ReadInt(byte[] bytes, int i) =>
            (bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3];

        private static byte[] ReadFile(string path, int maximum)
        {
            RejectReparsePoint(path);
            using (var stream = File.OpenRead(path)) return ReadBounded(stream, stream.Length, maximum);
        }

        private static byte[] ReadEntry(ZipArchive zip, string name, int maximum)
        {
            var entry = zip.GetEntry(name) ?? throw new InvalidDataException("Unity animation package is missing a frame or manifest.");
            using (var stream = entry.Open()) return ReadBounded(stream, entry.Length, maximum);
        }

        private static byte[] ReadBounded(Stream stream, long size, int maximum)
        {
            if (size < 1 || size > maximum) throw new InvalidDataException("Studio animation entry is outside supported bounds.");
            var bytes = new byte[(int)size];
            var offset = 0;
            while (offset < bytes.Length)
            {
                var count = stream.Read(bytes, offset, bytes.Length - offset);
                if (count == 0) throw new EndOfStreamException("Studio animation entry ended prematurely.");
                offset += count;
            }
            if (stream.ReadByte() != -1) throw new InvalidDataException("Studio animation entry length changed.");
            return bytes;
        }

        private static void WriteEntry(ZipArchive archive, string name, byte[] bytes)
        {
            var entry = archive.CreateEntry(name, CompressionLevel.NoCompression);
            entry.LastWriteTime = ZipDate;
            using (var stream = entry.Open()) stream.Write(bytes, 0, bytes.Length);
        }

        internal static void RejectReparsePoint(string path)
        {
            if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Studio animation paths must be regular files and directories.");
        }
    }
}
