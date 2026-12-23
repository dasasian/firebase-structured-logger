package fsl

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

func exportedNames(t *testing.T) []string {
	t.Helper()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	add := func(prefix string, identifiers ...*ast.Ident) {
		for _, identifier := range identifiers {
			if identifier.IsExported() {
				names = append(names, prefix+identifier.Name)
			}
		}
	}
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		parsed, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, declaration := range parsed.Decls {
			switch found := declaration.(type) {
			case *ast.FuncDecl:
				prefix := ""
				if found.Recv != nil {
					receiver := found.Recv.List[0].Type
					if pointer, ok := receiver.(*ast.StarExpr); ok {
						receiver = pointer.X
					}
					name := receiver.(*ast.Ident)
					if !name.IsExported() {
						continue
					}
					prefix = name.Name + "."
				}
				add(prefix, found.Name)
			case *ast.GenDecl:
				for _, spec := range found.Specs {
					switch spec := spec.(type) {
					case *ast.ValueSpec:
						add("", spec.Names...)
					case *ast.TypeSpec:
						add("", spec.Name)
						if structure, ok := spec.Type.(*ast.StructType); ok && spec.Name.IsExported() {
							for _, field := range structure.Fields.List {
								add(spec.Name.Name+".", field.Names...)
							}
						}
					}
				}
			}
		}
	}
	slices.Sort(names)
	return names
}

func TestThePublicNames(t *testing.T) {
	want := strings.Fields(`
		AttachmentConfig AttachmentConfig.AnswerBeforeSaved AttachmentConfig.Bucket AttachmentConfig.Prefix
		Attachments Call Call.FunctionName Call.Labels Call.RefusalOf Call.UserID
		Config Config.AppID Config.Attachments Config.Bucket Config.Labels Config.LogLocalDir Config.MinSeverity Config.SourceMaps Config.Traces
		Context Extra HTTPLogConfig HTTPLogConfig.AllowOrigin HTTPLogConfig.MaxBodyBytes InitLogger Labels
		LogDebug LogError LogInfo LogWarn NewHTTPLogHandler SourceMapConfig SourceMapConfig.Bucket
		SourceMapConfig.Prefix Unauthenticated
		Severity SeverityDebug SeverityError SeverityInfo SeverityWarning
		WithLogging WithRequestTrace WithTraceHeaders
		StartTrace Trace Trace.End Trace.StartStep Trace.Step TraceStep TraceStep.End TraceLimits TraceLimits.Steps TraceLimits.WarnAfter WithTrace`)
	slices.Sort(want)
	if got := exportedNames(t); !slices.Equal(got, want) {
		t.Errorf("the public names are\n%v\nnot\n%v", got, want)
	}
}

func TestTheKeysFslWritesAreThoseOfTheOtherLoggers(t *testing.T) {
	types, err := os.ReadFile("../typescript/src/shared/types.ts")
	if os.IsNotExist(err) {
		t.Skip("this copy of the module has no repo around it")
	}
	if err != nil {
		t.Fatal(err)
	}
	list := regexp.MustCompile(`(?s)export const BASE_LABEL_KEYS = \[(.*?)\]`).FindSubmatch(types)
	keys := regexp.MustCompile(`'(\w+)'`).FindAllSubmatch(list[1], -1)
	for _, key := range keys {
		if !keysFslWrites[string(key[1])] {
			t.Errorf("%s is missing", key[1])
		}
	}
	if len(keys) != len(keysFslWrites) {
		t.Errorf("%d keys here, %d in types.ts", len(keysFslWrites), len(keys))
	}
}
