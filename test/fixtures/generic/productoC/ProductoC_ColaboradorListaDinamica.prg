define class ProductoC_ColaboradorListaDinamica as ProductoA_ColaboradorListaDinamica of ProductoA_ColaboradorListaDinamica.prg

	#if .f.
		local this as ProductoC_ColaboradorListaDinamica of ProductoC_ColaboradorListaDinamica.prg
	#endif

	*-----------------------------------------------------------------------------------------
	protected function ObtenerConcepto( tcClave as String ) as String
		local lcRetorno as String
		do case
			case tcClave == "X.Y"
				lcRetorno = "XY"
			otherwise
				lcRetorno = dodefault( tcClave )
		endcase
		return lcRetorno
	endfunc

enddefine
