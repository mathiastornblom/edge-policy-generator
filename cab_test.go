package main

import (
	"archive/zip"
	"bytes"
	"compress/flate"
	"encoding/binary"
	"testing"
)

// makeCab builds a one-file MSZIP cabinet, split into blocks of blockSize bytes
// that use the previous output as dictionary, like Microsoft's cabinets.
func makeCab(t *testing.T, name string, data []byte, blockSize int) []byte {
	t.Helper()
	var blocks [][]byte
	var sizes []int
	for off := 0; off < len(data); off += blockSize {
		end := min(off+blockSize, len(data))
		var b bytes.Buffer
		b.WriteString("CK")
		w, err := flate.NewWriterDict(&b, flate.BestCompression, data[max(0, off-32768):off])
		if err != nil {
			t.Fatal(err)
		}
		w.Write(data[off:end])
		w.Close()
		blocks = append(blocks, b.Bytes())
		sizes = append(sizes, end-off)
	}
	le := binary.LittleEndian
	hdr := make([]byte, 36)
	copy(hdr, "MSCF")
	folder := make([]byte, 8)
	file := make([]byte, 16)
	fileTable := append(file, append([]byte(name), 0)...)
	coffFiles := 36 + len(folder)
	dataStart := coffFiles + len(fileTable)
	le.PutUint32(hdr[16:], uint32(coffFiles))
	le.PutUint16(hdr[26:], 1)
	le.PutUint16(hdr[28:], 1)
	le.PutUint32(folder[0:], uint32(dataStart))
	le.PutUint16(folder[4:], uint16(len(blocks)))
	le.PutUint16(folder[6:], 1)
	le.PutUint32(fileTable[0:], uint32(len(data)))
	out := append(append(hdr, folder...), fileTable...)
	for i, b := range blocks {
		h := make([]byte, 8)
		le.PutUint16(h[4:], uint16(len(b)))
		le.PutUint16(h[6:], uint16(sizes[i]))
		out = append(append(out, h...), b...)
	}
	le.PutUint32(out[8:], uint32(len(out)))
	return out
}

func TestExtractCab(t *testing.T) {
	var data []byte
	for i := 0; i < 20000; i++ {
		data = append(data, []byte("policy templates repeat across blocks ")...)
		data = append(data, byte(i), byte(i>>8))
	}
	cab := makeCab(t, "MicrosoftEdgePolicyTemplates.zip", data, 32768)
	name, got, err := extractCab(cab, nil)
	if err != nil {
		t.Fatal(err)
	}
	if name != "MicrosoftEdgePolicyTemplates.zip" || !bytes.Equal(got, data) {
		t.Errorf("got %s, %d bytes, want %d bytes", name, len(got), len(data))
	}
	if _, _, err := extractCab([]byte("not a cab"), nil); err == nil {
		t.Error("expected an error for a non-cabinet")
	}
}

func TestPolicyFilesFromCab(t *testing.T) {
	var z bytes.Buffer
	zw := zip.NewWriter(&z)
	w, _ := zw.Create(policyList)
	w.Write([]byte("<html>policy list</html>"))
	w, _ = zw.Create(versionFile)
	w.Write([]byte("MAJOR=159\nMINOR=0\nBUILD=1\nPATCH=2\n"))
	zw.Close()
	cab := makeCab(t, "MicrosoftEdgePolicyTemplates.zip", z.Bytes(), 32768)
	doc, ver, err := policyFiles(cab)
	if err != nil {
		t.Fatal(err)
	}
	if string(doc) != "<html>policy list</html>" || parseVersionFile(ver) != "159.0.1.2" {
		t.Errorf("doc %q version %q", doc, ver)
	}
}
