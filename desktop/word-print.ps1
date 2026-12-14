# Static Windows PowerShell 5.1 worker. The two filenames are fixed by the host.
$ErrorActionPreference = 'Stop'
$source = [IO.Path]::Combine($env:MARGIN_WORD_DIR, 'preview.docx')
$output = [IO.Path]::Combine($env:MARGIN_WORD_DIR, 'preview.pdf')

Add-Type -ReferencedAssemblies 'System.IO.Compression', 'WindowsBase', 'System.Xml', 'System.Xml.Linq' -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.IO.Packaging;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Microsoft.Win32.SafeHandles;

public static class WordPackage {
    const string MainType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
    const string MainNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const string Relations = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
    const int MiB = 1024 * 1024;
    const RegexOptions IgnoreCase = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
    static readonly Regex ActivePart = new Regex(@"vba|macroEnabled|activeX|embeddings/|oleObject|customUI|webextension|_xmlsignatures/|attachedToolbars", IgnoreCase);
    static readonly Regex ActiveElement = new Regex(@"^(attachedTemplate|altChunk|subDoc|object|oleObject|control|movie|script|mailMerge|dataSource|saveThroughXslt|webExtension|webVideoPr|entryMacro|exitMacro|smartTagType)$", IgnoreCase);
    static readonly Regex DirectLink = new Regex(@"^(src|href|althref|link|codebase|base|sourceFileName|movie|script|action)$", IgnoreCase);
    // Word may split field instructions across arbitrary runs. Each instruction
    // must start with a known local command, including in headers and revisions.
    static readonly Regex LocalField = new Regex(@"^\s*(PAGE|NUMPAGES|SECTION|SECTIONPAGES|PAGEREF|REF|NOTEREF|STYLEREF|SEQ|TOC|TC|DATE|TIME|CREATEDATE|SAVEDATE|LISTNUM|AUTONUM|SYMBOL|TITLE|AUTHOR|DOCPROPERTY)(\s|$)", IgnoreCase);
    static readonly Regex LocalRelation = new Regex(@"/(officeDocument|core-properties|extended-properties|custom-properties|thumbnail|styles|stylesWithEffects|settings|webSettings|fontTable|numbering|theme|header|footer|footnotes|endnotes|comments|commentsExtended|commentsExtensible|commentsIds|people|image|hyperlink|customXml|customXmlProps|chart|chartStyle|chartColorStyle|diagramData|diagramLayout|diagramQuickStyle|diagramColors|diagramDrawing)$", IgnoreCase);

    static void Require(bool value) {
        if (!value) throw new InvalidDataException();
    }

    // Check the complete package before Word starts. No relationship is fetched.
    // Do not change Word.Options.UpdateLinksAtOpen or UpdateLinksAtPrint: they
    // are user preferences. Reject all resources that would need a link update.
    static HashSet<string> Links(Package package, IEnumerable<PackageRelationship> relations) {
        var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var rel in relations) {
            var target = rel.TargetUri;
            if (rel.TargetMode == TargetMode.External) {
                Require(rel.RelationshipType == Relations + "hyperlink" && target.IsAbsoluteUri &&
                    (target.Scheme == "http" || target.Scheme == "https" || target.Scheme == "mailto"));
                ids.Add(rel.Id);
            } else {
                Require(LocalRelation.IsMatch(rel.RelationshipType) && !target.IsAbsoluteUri &&
                    !Regex.IsMatch(target.OriginalString, @"[:\\%]|//|\s") &&
                    package.PartExists(PackUriHelper.ResolvePartUri(rel.SourceUri, target)));
            }
        }
        return ids;
    }

    static void CheckXml(PackagePart part, HashSet<string> links) {
        var settings = new XmlReaderSettings {
            DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 16 * MiB
        };
        using (var stream = part.GetStream(FileMode.Open, FileAccess.Read))
        using (var reader = XmlReader.Create(stream, settings)) {
            var xml = XDocument.Load(reader);
            if (part.Uri.OriginalString.Equals("/word/document.xml", StringComparison.OrdinalIgnoreCase))
                Require(part.ContentType == MainType && xml.Root.Name == XName.Get("document", MainNamespace));
            foreach (var node in xml.DescendantNodes()) {
                Require(node.NodeType != XmlNodeType.ProcessingInstruction);
                var element = node as XElement;
                if (element == null) continue;
                string name = element.Name.LocalName;
                Require(!ActiveElement.IsMatch(name));
                if (name == "instrText" || name == "delInstrText") Require(LocalField.IsMatch(element.Value));
                bool simple = name == "fldSimple";
                foreach (var attr in element.Attributes()) {
                    if (attr.IsNamespaceDeclaration) continue;
                    string key = attr.Name.LocalName;
                    // DrawingML font tables name writing systems with @script.
                    Require(!DirectLink.IsMatch(key) || (name == "font" && key == "script"));
                    if (key == "instr") {
                        Require(LocalField.IsMatch(attr.Value));
                        simple = false;
                    }
                    // An external hyperlink id must never double as an image,
                    // template or other resource id, even in a fallback branch.
                    if (links.Contains(attr.Value.Trim()))
                        Require(key == "id" && (name == "hyperlink" || name == "hlinkClick"));
                }
                Require(!simple);
            }
        }
    }

    public static void Check(Stream file) {
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        long total = 0;
        using (var zip = new ZipArchive(file, ZipArchiveMode.Read, true)) {
            Require(zip.Entries.Count <= 5000);
            foreach (var entry in zip.Entries) {
                var name = entry.FullName;
                Require(!Regex.IsMatch(name, @"[:\\%\x00-\x1f]|//|^/|(^|/)\.{1,2}(/|$)"));
                if (name.EndsWith("/")) { Require(entry.Length == 0); continue; }
                Require(names.Add(name) && !ActivePart.IsMatch(name));
                bool xml = Regex.IsMatch(name, @"\.(xml|rels)$", IgnoreCase);
                Require(entry.Length <= (xml ? 16 : 64) * MiB && (total += entry.Length) <= 200 * MiB &&
                    (entry.Length <= MiB || entry.Length <= 300 * entry.CompressedLength));
            }
        }
        Require(names.Remove("[Content_Types].xml") && names.Contains("word/document.xml"));
        file.Position = 0;
        using (var package = Package.Open(file, FileMode.Open, FileAccess.Read)) {
            Require(Links(package, package.GetRelationships()).Count == 0);
            bool main = false;
            foreach (var rel in package.GetRelationshipsByType(Relations + "officeDocument")) {
                Require(!main && PackUriHelper.ResolvePartUri(rel.SourceUri, rel.TargetUri).OriginalString == "/word/document.xml");
                main = true;
            }
            Require(main);
            foreach (var part in package.GetParts()) {
                var name = part.Uri.OriginalString.Substring(1);
                Require(names.Remove(name) && !ActivePart.IsMatch(part.ContentType));
                if (PackUriHelper.IsRelationshipPartUri(part.Uri)) {
                    Require(name == "_rels/.rels" || package.PartExists(PackUriHelper.GetSourcePartUriFromRelationshipPartUri(part.Uri)));
                    continue;
                }
                var links = Links(package, part.GetRelationships());
                if (name.EndsWith(".xml", StringComparison.OrdinalIgnoreCase)) {
                    Require(part.ContentType == "application/xml" || part.ContentType.EndsWith("+xml"));
                    CheckXml(part, links);
                } else {
                    Require(links.Count == 0 && Regex.IsMatch(name, @"\.(png|jpe?g|gif|bmp|tiff?)$", IgnoreCase) &&
                        Regex.IsMatch(part.ContentType, @"^image/(png|jpe?g|gif|bmp|tiff?)$", IgnoreCase));
                }
            }
            Require(names.Count == 0);
        }
    }
}

// COM starts Word outside the PowerShell process tree. Bind only the newly
// created hidden Word window to a private, non-inheritable kill-on-close job.
// Closing the worker on timeout then closes the job without guessing a PID.
public static class WordJob {
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string kind, string title);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int id);
    [DllImport("kernel32.dll")] static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref Limits limits, int size);
    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinSet, MaxSet;
        public uint MaxProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
        public ulong Reads, Writes, Other, ReadBytes, WrittenBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    static SafeFileHandle job;
    static Process instance;
    public static bool Identified { get; private set; }

    public static bool Attach(string caption, DateTime started) {
        int id;
        if (GetWindowThreadProcessId(FindWindow("OpusApp", caption), out id) == 0) return false;
        instance = Process.GetProcessById(id);
        if (!instance.ProcessName.Equals("WINWORD", StringComparison.OrdinalIgnoreCase) ||
            instance.StartTime.ToUniversalTime() < started) return false;
        Identified = true;
        job = CreateJobObject(IntPtr.Zero, null);
        var limits = new Limits { Flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        return !job.IsInvalid && SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)) &&
            AssignProcessToJobObject(job, instance.Handle);
    }

    public static void Release(bool quit) {
        if (quit) instance.WaitForExit(3000);
        else {
            var limits = new Limits();
            SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits));
        }
        job.Dispose();
        instance.Dispose();
    }
}
'@

$status = 20
$file = $word = $document = $null
$owned = $quit = $false
$noSave = 0
try {
    # Hold a read/share-read handle from validation until export is complete.
    $file = [IO.File]::OpenRead($source)
    [WordPackage]::Check($file)

    $status = 21
    if ([Type]::GetTypeFromProgID('Word.Application').GUID -ne [Guid]'000209ff-0000-0000-c000-000000000046') {
        throw 'Microsoft Word is not registered'
    }
    $started = [DateTime]::UtcNow
    $word = New-Object -ComObject Word.Application
    if ($word.Name -ne 'Microsoft Word') { throw 'Word unavailable' }
    $status = 22
    if ($word.Visible -or $word.Documents.Count -or $word.ProtectedViewWindows.Count) { throw 'Word in use' }
    $caption = 'Margin-' + [Guid]::NewGuid().ToString('N')
    $previous = $word.Caption
    try {
        $word.Caption = $caption
        $owned = [WordJob]::Attach($caption, $started)
    } finally { $word.Caption = $previous }
    if (!$owned) { throw 'Cannot isolate Word' }

    $status = 23
    $word.AutomationSecurity = 3 # msoAutomationSecurityForceDisable
    $word.DisplayAlerts = 0
    $missing = [Type]::Missing
    # ConfirmConversions=false, ReadOnly=true, AddToRecentFiles=false,
    # Format=wdOpenFormatXMLDocument, Visible=false, OpenAndRepair=false,
    # NoEncodingDialog=true.
    # InvokeMember avoids PowerShell 5.1 converting optional COM variants.
    $open = @($source, $false, $true, $false, $missing, $missing, $false, $missing,
        $missing, 9, $missing, $false, $false, $missing, $true, $missing)
    $documents = $word.Documents
    $document = $documents.GetType().InvokeMember('OpenNoRepairDialog', [Reflection.BindingFlags]::InvokeMethod,
        $null, $documents, $open)
    if (!$document.ReadOnly -or $document.FullName -ne $source) { throw 'Unexpected document' }
    $document.ExportAsFixedFormat($output, 17, $false) # wdExportFormatPDF
    $status = 0
} catch {
    # Never expose COM exceptions, temporary paths or document data to the UI.
} finally {
    if ($null -ne $document) {
        try { $document.Close([ref]$noSave) } catch { $status = 23 }
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($document)
    }
    # A private instance can still be identified when the OS denies job binding.
    if ([WordJob]::Identified) {
        try {
            if (!$word.Visible -and !$word.Documents.Count -and !$word.ProtectedViewWindows.Count) {
                $quit = $true
                $word.Quit([ref]$noSave)
            }
        } finally { if ($owned) { [WordJob]::Release($quit) } }
    }
    if ($null -ne $word) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($word) }
    if ($null -ne $file) { $file.Dispose() }
}
exit $status
