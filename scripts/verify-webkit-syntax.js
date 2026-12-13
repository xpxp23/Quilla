// Run with the target JavaScriptCore shell, not Node. Parse only, without DOM or IPC.
(function (files) {
  if (!files.length || typeof checkModuleSyntax !== "function") {
    throw new Error("Expected JavaScriptCore and a list of production modules");
  }
  var rejected = false;
  try { checkModuleSyntax("export const = invalid;"); }
  catch (error) { rejected = true; }
  if (!rejected) throw new Error("JavaScriptCore did not reject malformed syntax");

  var failed = 0;
  for (var i = 0; i < files.length; i++) {
    try { checkModuleSyntax(readFile(files[i])); }
    catch (error) {
      failed++;
      print(files[i] + " " + error);
    }
  }
  print("JavaScriptCore checked " + files.length + " modules, " + failed + " failed");
  if (failed) throw new Error("Incompatible WebKitGTK production modules");
})(arguments);
