import React, { useState, useRef, useEffect } from "react";
import { Stage, Layer, Image as KonvaImage, Arrow, Circle, Text, Transformer } from "react-konva";
import useImage from "use-image";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DialogClose } from "@/components/ui/dialog";
import {
  ArrowUpRight,
  Circle as CircleIcon,
  Type,
  RotateCw,
  Plus,
  Minus,
  Trash2,
  Copy,
} from "lucide-react";

type AnnotationType = "arrow" | "text" | "circle";

interface Annotation {
  id: string;
  type: AnnotationType;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  color: string;
  text?: string;
  fontSize?: number;
  radius?: number;
}

export function AnnotatePopup({ image: imgData, onSave }: { image: any, onSave: (annotations: Annotation[]) => void }) {
  const [image] = useImage(imgData.dataUrl);
  const [annotations, setAnnotations] = useState<Annotation[]>(imgData.annotations || []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  
  const stageRef = useRef<any>(null);
  const trRef = useRef<any>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: 800, height: 600 });

  useEffect(() => {
    const updateDimensions = () => {
      if (containerRef.current) {
        setDimensions({
          width: containerRef.current.offsetWidth,
          height: containerRef.current.offsetHeight
        });
      }
    };
    
    updateDimensions();
    window.addEventListener('resize', updateDimensions);
    return () => window.removeEventListener('resize', updateDimensions);
  }, []);

  const checkDeselect = (e: any) => {
    const clickedOnEmpty = e.target === e.target.getStage() || e.target.attrs.id === 'bg-image';
    if (clickedOnEmpty) {
      setSelectedId(null);
    }
  };

  useEffect(() => {
    if (selectedId && trRef.current) {
      const node = stageRef.current.findOne(`#${selectedId}`);
      if (node) {
        trRef.current.nodes([node]);
        trRef.current.getLayer().batchDraw();
      }
    }
  }, [selectedId, annotations]);

  const addArrow = () => {
    const centerX = image ? image.width / 2 : 150;
    const centerY = image ? image.height / 2 : 150;
    const newArrow: Annotation = {
      id: `arrow_${Date.now()}`,
      type: "arrow",
      x: centerX - 50,
      y: centerY - 50,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      color: "#ef4444",
    };
    setAnnotations([...annotations, newArrow]);
    setSelectedId(newArrow.id);
  };

  const addText = () => {
    const centerX = image ? image.width / 2 : 150;
    const centerY = image ? image.height / 2 : 150;
    const newText: Annotation = {
      id: `text_${Date.now()}`,
      type: "text",
      x: centerX,
      y: centerY,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      color: "#ef4444",
      text: "New label",
      fontSize: 24,
    };
    setAnnotations([...annotations, newText]);
    setSelectedId(newText.id);
  };

  const addCircle = () => {
    const centerX = image ? image.width / 2 : 150;
    const centerY = image ? image.height / 2 : 150;
    const newCircle: Annotation = {
      id: `circle_${Date.now()}`,
      type: "circle",
      x: centerX,
      y: centerY,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      color: "#ef4444",
      radius: 45,
    };
    setAnnotations([...annotations, newCircle]);
    setSelectedId(newCircle.id);
  };

  const rotateSelected = () => {
    if (!selectedId) return;
    setAnnotations(
      annotations.map((ann) =>
        ann.id === selectedId ? { ...ann, rotation: ann.rotation + 45 } : ann
      )
    );
  };

  const increaseSize = () => {
    if (!selectedId) return;
    setAnnotations(
      annotations.map((ann) =>
        ann.id === selectedId
          ? { ...ann, scaleX: ann.scaleX * 1.2, scaleY: ann.scaleY * 1.2 }
          : ann
      )
    );
  };

  const decreaseSize = () => {
    if (!selectedId) return;
    setAnnotations(
      annotations.map((ann) =>
        ann.id === selectedId
          ? { ...ann, scaleX: ann.scaleX * 0.8, scaleY: ann.scaleY * 0.8 }
          : ann
      )
    );
  };

  const deleteSelected = () => {
    if (!selectedId) return;
    setAnnotations(annotations.filter((ann) => ann.id !== selectedId));
    setSelectedId(null);
  };

  const duplicateSelected = () => {
    if (!selectedId) return;
    const selected = annotations.find(a => a.id === selectedId);
    if (selected) {
      const newAnn = {
        ...selected,
        id: `${selected.type}_${Date.now()}`,
        x: selected.x + 20,
        y: selected.y + 20,
      };
      setAnnotations([...annotations, newAnn]);
      setSelectedId(newAnn.id);
    }
  };

  const changeColor = (color: string) => {
    if (!selectedId) return;
    setAnnotations(
      annotations.map((ann) =>
        ann.id === selectedId ? { ...ann, color } : ann
      )
    );
  };

  const changeSelectedTextFontSize = (fontSize: number) => {
    if (!selectedId) return;
    setAnnotations(
      annotations.map((ann) =>
        ann.id === selectedId && ann.type === "text"
          ? { ...ann, fontSize: Math.min(72, Math.max(12, fontSize)) }
          : ann
      )
    );
  };

  const handleDragEnd = (e: any, id: string) => {
    setAnnotations(
      annotations.map((ann) =>
        ann.id === id
          ? { ...ann, x: e.target.x(), y: e.target.y() }
          : ann
      )
    );
  };

  const handleTransformEnd = (e: any, id: string) => {
    const node = stageRef.current.findOne(`#${id}`);
    if (node) {
      setAnnotations(
        annotations.map((ann) =>
          ann.id === id
            ? {
                ...ann,
                x: node.x(),
                y: node.y(),
                rotation: node.rotation(),
                scaleX: node.scaleX(),
                scaleY: node.scaleY(),
              }
            : ann
        )
      );
    }
  };

  const selectedAnnotation = annotations.find((a) => a.id === selectedId);

  return (
    <div className="flex h-full w-full bg-slate-900 text-white">
      {/* Main Annotation View */}
      <section className="flex-1 relative flex flex-col p-6 min-w-0">
        
        {/* Top Explicit Toolbar */}
        <div className="flex flex-wrap items-center gap-2 mb-4 p-3 bg-slate-800/80 backdrop-blur-xl rounded-xl border border-white/10 shadow-lg z-20">
          <Button onClick={addArrow} className="flex items-center gap-2 h-8 text-xs shrink-0">
            <ArrowUpRight className="w-3 h-3" /> Add Arrow
          </Button>
          <Button onClick={addText} className="flex items-center gap-2 h-8 text-xs shrink-0">
            <Type className="w-3 h-3" /> Add Text Label
          </Button>
          <Button onClick={addCircle} className="flex items-center gap-2 h-8 text-xs shrink-0">
            <CircleIcon className="w-3 h-3" /> Add Circle
          </Button>
          
          <div className="hidden sm:block w-px h-6 bg-white/10 mx-1"></div>
          
          <Button 
            onClick={rotateSelected} 
            disabled={!selectedId}
            variant="outline" 
            className="flex items-center gap-2 disabled:opacity-50 h-8 text-xs shrink-0"
          >
            <RotateCw className="w-3 h-3" /> Rotate
          </Button>
          <Button 
            onClick={increaseSize} 
            disabled={!selectedId}
            variant="outline" 
            className="flex items-center gap-2 disabled:opacity-50 h-8 text-xs shrink-0"
          >
            <Plus className="w-3 h-3" /> Increase Size
          </Button>
          <Button 
            onClick={decreaseSize} 
            disabled={!selectedId}
            variant="outline" 
            className="flex items-center gap-2 disabled:opacity-50 h-8 text-xs shrink-0"
          >
            <Minus className="w-3 h-3" /> Decrease Size
          </Button>
          
          <div className="hidden sm:block w-px h-6 bg-white/10 mx-1"></div>
          
          <Button 
            onClick={duplicateSelected} 
            disabled={!selectedId}
            variant="outline" 
            className="flex items-center gap-2 disabled:opacity-50 h-8 text-xs shrink-0"
          >
            <Copy className="w-3 h-3" /> Duplicate
          </Button>
          <Button 
            onClick={deleteSelected} 
            disabled={!selectedId}
            variant="destructive" 
            className="flex items-center gap-2 disabled:opacity-50 h-8 text-xs shrink-0"
          >
            <Trash2 className="w-3 h-3" /> Delete
          </Button>

          {selectedAnnotation?.type === "text" && (
            <>
              <div className="hidden sm:block w-px h-6 bg-white/10 mx-1"></div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400 font-medium">Label:</span>
                <input
                  type="text"
                  className="bg-slate-900 border border-white/10 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-orange-500 w-48"
                  value={selectedAnnotation.text || ""}
                  onChange={(e) => {
                    setAnnotations(annotations.map(a => 
                      a.id === selectedId ? { ...a, text: e.target.value } : a
                    ));
                  }}
                />
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400 font-medium">Size:</span>
                <input
                  type="number"
                  min="12"
                  max="72"
                  className="bg-slate-900 border border-white/10 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-orange-500 w-20"
                  value={selectedAnnotation.fontSize || 24}
                  onChange={(e) => changeSelectedTextFontSize(Number(e.target.value || 24))}
                />
              </div>
            </>
          )}
        </div>

        {/* Main Canvas Container */}
        <div className="relative w-full flex-1 flex flex-col min-h-0">
          {/* Annotation Layer using Konva */}
          <div ref={containerRef} className="flex-1 relative rounded-xl overflow-hidden bg-black flex items-center justify-center shadow-2xl ring-1 ring-white/10">
            <div className="absolute inset-0 flex items-center justify-center">
              <Stage
                width={dimensions.width}
                height={dimensions.height}
                scaleX={image ? Math.min(dimensions.width / image.width, dimensions.height / image.height) : 1}
                scaleY={image ? Math.min(dimensions.width / image.width, dimensions.height / image.height) : 1}
                x={image ? (dimensions.width - image.width * Math.min(dimensions.width / image.width, dimensions.height / image.height)) / 2 : 0}
                y={image ? (dimensions.height - image.height * Math.min(dimensions.width / image.width, dimensions.height / image.height)) / 2 : 0}
                onMouseDown={checkDeselect}
                onTouchStart={checkDeselect}
                ref={stageRef}
                className="bg-slate-950"
              >
                <Layer>
                  {image && (
                    <KonvaImage
                      image={image}
                      id="bg-image"
                      width={image.width}
                      height={image.height}
                      x={0}
                      y={0}
                    />
                  )}
                  
                  {annotations.map((ann) => {
                    if (ann.type === "arrow") {
                      return (
                        <Arrow
                          key={ann.id}
                          id={ann.id}
                          points={[0, 0, 100, 100]}
                          pointerLength={15}
                          pointerWidth={15}
                          fill={ann.color}
                          stroke={ann.color}
                          strokeWidth={6}
                          x={ann.x}
                          y={ann.y}
                          rotation={ann.rotation}
                          scaleX={ann.scaleX}
                          scaleY={ann.scaleY}
                          draggable
                          onClick={() => setSelectedId(ann.id)}
                          onTap={() => setSelectedId(ann.id)}
                          onDragEnd={(e) => handleDragEnd(e, ann.id)}
                          onTransformEnd={(e) => handleTransformEnd(e, ann.id)}
                        />
                      );
                    } else if (ann.type === "text") {
                      return (
                        <Text
                          key={ann.id}
                          id={ann.id}
                          text={ann.text}
                          fontSize={ann.fontSize || 24}
                          fill={ann.color}
                          x={ann.x}
                          y={ann.y}
                          rotation={ann.rotation}
                          scaleX={ann.scaleX}
                          scaleY={ann.scaleY}
                          draggable
                          onClick={() => setSelectedId(ann.id)}
                          onTap={() => setSelectedId(ann.id)}
                          onDragEnd={(e) => handleDragEnd(e, ann.id)}
                          onTransformEnd={(e) => handleTransformEnd(e, ann.id)}
                          padding={10}
                        />
                      );
                    } else if (ann.type === "circle") {
                      return (
                        <Circle
                          key={ann.id}
                          id={ann.id}
                          x={ann.x}
                          y={ann.y}
                          radius={ann.radius || 45}
                          stroke={ann.color}
                          strokeWidth={6}
                          fillEnabled={false}
                          rotation={ann.rotation}
                          scaleX={ann.scaleX}
                          scaleY={ann.scaleY}
                          draggable
                          onClick={() => setSelectedId(ann.id)}
                          onTap={() => setSelectedId(ann.id)}
                          onDragEnd={(e) => handleDragEnd(e, ann.id)}
                          onTransformEnd={(e) => handleTransformEnd(e, ann.id)}
                        />
                      );
                    }
                    return null;
                  })}
                  
                  {selectedId && (
                    <Transformer
                      ref={trRef}
                      boundBoxFunc={(oldBox, newBox) => {
                        if (newBox.width < 5 || newBox.height < 5) {
                          return oldBox;
                        }
                        return newBox;
                      }}
                    />
                  )}
                </Layer>
              </Stage>
            </div>
          </div>

          {/* Bottom Controls */}
          <div className="mt-4 flex items-center justify-end">
            <div className="flex gap-3">
              <DialogClose render={
                <Button
                  variant="ghost"
                />
              }>
                Cancel
              </DialogClose>
              <DialogClose render={
                <Button 
                  className="shadow-lg px-8"
                  onClick={() => onSave(annotations)}
                />
              }>
                Save Annotations
              </DialogClose>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
