#r "Microsoft.CodeAnalysis"
#r "Microsoft.CodeAnalysis.CSharp"

using System;
using System.Linq;
using System.Text.Json;
using Microsoft.CodeAnalysis.CSharp;

var tree = CSharpSyntaxTree.ParseText(Console.In.ReadToEnd());
var reports = tree.GetDiagnostics().Where(item => item.Location.IsInSource).Take(500).Select(item => new {
    start = item.Location.SourceSpan.Start,
    length = item.Location.SourceSpan.Length,
    severity = item.Severity.ToString().ToLowerInvariant(),
    message = item.Id + ": " + item.GetMessage()
});
Console.WriteLine(JsonSerializer.Serialize(reports));
